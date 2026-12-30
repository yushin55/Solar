import io
import json
import struct
import zipfile

import httpx
import pytest
from fastapi.testclient import TestClient

from app import chat_document, doc_conditions, support_chat
from app.main import create_app
from app.store import LocalRepository

SPEC = """태양광 발전설비 설치 조건서
후보지명: 예당 수상 시범단지
위도: 36.6512
경도: 126.7893
설치장소 유형: 수상
설비용량 : 1.2 MW
모듈출력(W) 640 W
경사각 12°
방위각: 정남향
"""


@pytest.fixture
def service(tmp_path, monkeypatch):
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("", "test-model"))
    repo = LocalRepository(tmp_path / "doc.sqlite3")
    with TestClient(create_app(repo, seed=False)) as client:
        project = client.post("/api/projects", json={"name": "문서"}).json()["id"]
        yield client, f"/api/projects/{project}"
    repo.close()


def zipped(files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, text in files.items():
            archive.writestr(name, text)
    return buffer.getvalue()


def docx(text):
    body = "".join(f"<w:p><w:r><w:t>{line}</w:t></w:r></w:p>" for line in text.splitlines())
    return zipped({"word/document.xml": f'<w:document xmlns:w="w"><w:body>{body}</w:body></w:document>'})


def hwpx(text):
    body = "".join(f"<hp:p><hp:run><hp:t>{line}</hp:t></hp:run></hp:p>" for line in text.splitlines())
    return zipped({"Contents/section0.xml": f'<hs:sec xmlns:hs="s" xmlns:hp="p">{body}</hs:sec>'})


def pdf(lines):
    stream = "BT /F1 12 Tf 50 750 Td 14 TL " + " ".join(f"({line}) Tj T*" for line in lines) + " ET"
    objects = ["<< /Type /Catalog /Pages 2 0 R >>",
               "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
               "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
               f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream",
               "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = b"%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    return out


@pytest.mark.parametrize("name,content", [
    ("조건서.txt", SPEC.encode("cp949")),
    ("조건서.docx", docx(SPEC)),
    ("조건서.hwpx", hwpx(SPEC)),
], ids=["txt", "docx", "hwpx"])
def test_document_rules_read_conditions(name, content):
    result = doc_conditions.extract(name, content, settings=("", ""))
    assert result["reader"] == "rules" and result["source"] == "document"
    row, = result["rows"]
    assert row["values"] == {"name": "예당 수상 시범단지", "latitude": "36.6512", "longitude": "126.7893",
                             "site_type": "floating", "target_capacity_kw": "1200", "module_power_w": "640",
                             "tilt": "12", "azimuth": "180"}
    assert "설비용량(kW) 1200" in row["summary"]


def test_pdf_text_and_apply_creates_design(service):
    client, project = service
    raw = pdf(["capacity_kw: 750 kW", "tilt_deg 25", "lat 36.40", "lon 127.38", "site type: land"])
    preview = client.post("/api/support/file-preview", files={"file": ("rfp.pdf", raw, "application/pdf")})
    assert preview.status_code == 200, preview.text
    row, = preview.json()["rows"]
    assert row["values"]["target_capacity_kw"] == "750" and row["values"]["tilt"] == "25"
    # No site type in English labels: the apply step asks for it like any other file.
    response = client.post(project + "/support/apply", json={"filename": "rfp.pdf", "values": row["values"]}).json()
    assert response["kind"] == "questions" and [f["key"] for f in response["fields"]] == ["site_type"]
    applied = client.post(project + "/support/apply",
                          json={"filename": "rfp.pdf", "values": {**row["values"], "site_type": "land"}}).json()
    assert applied["kind"] == "applied"
    equipment = applied["design"]["equipment"]
    assert (equipment["capacity_mode"], equipment["target_capacity_kw"], equipment["tilt"]) == ("capacity", 750, 25)


def test_gemini_rows_are_cleaned(monkeypatch):
    sent = []
    site = {"target_capacity_kw": "500", "tilt": "없음", "bogus": "1", "address": "  충남 예산군  응봉면 ",
            "evidence": "설치용량 500kW 이상"}

    def handler(request):
        sent.append(json.loads(request.content))
        answer = json.dumps({"sites": [site], "notes": ""}, ensure_ascii=False)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": answer}]}}]})
    original = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kw: original(transport=httpx.MockTransport(handler), **kw))
    result = doc_conditions.extract("공고.docx", docx("설치용량 500kW 이상"), settings=("key", "m"))
    row, = result["rows"]
    assert result["reader"] == "gemini"
    assert row["values"] == {"target_capacity_kw": "500", "address": "충남 예산군 응봉면"}
    assert row["evidence"] == "설치용량 500kW 이상"
    part, = sent[0]["contents"][0]["parts"]
    assert "설치용량 500kW 이상" in part["text"]
    assert sent[0]["generationConfig"]["responseMimeType"] == "application/json"


def test_scanned_pdf_is_sent_to_gemini_as_pdf(monkeypatch):
    sent = []

    def handler(request):
        sent.append(json.loads(request.content))
        answer = json.dumps({"sites": [{"tilt": "15"}]})
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": answer}]}}]})
    original = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kw: original(transport=httpx.MockTransport(handler), **kw))
    result = doc_conditions.extract("scan.pdf", pdf([]), settings=("key", "m"))
    assert result["rows"][0]["values"] == {"tilt": "15"}
    assert sent[0]["contents"][0]["parts"][0]["inline_data"]["mime_type"] == "application/pdf"


def test_gemini_failure_falls_back_to_rules(monkeypatch):
    def broken(*args):
        raise ValueError("bad json")
    monkeypatch.setattr(doc_conditions, "_gemini_sites", broken)
    result = doc_conditions.extract("조건.txt", "경사각: 20도\n설비용량 300kW".encode(), settings=("key", "m"))
    assert result["reader"] == "rules"
    assert result["rows"][0]["values"] == {"tilt": "20", "target_capacity_kw": "300"}


def test_unrelated_or_broken_documents_are_rejected(service):
    client, _ = service
    unrelated = client.post("/api/support/file-preview", files={"file": ("회의록.txt", "점심 메뉴 정하기".encode())})
    assert unrelated.status_code == 422 and "설치 조건을 찾지 못했습니다" in unrelated.json()["detail"]
    broken = client.post("/api/support/file-preview", files={"file": ("조건.hwp", b"not an ole file")})
    assert broken.status_code == 422
    too_big = doc_conditions.DOC_MAX_BYTES + 1
    with pytest.raises(ValueError, match="10 MB"):
        doc_conditions.extract("big.pdf", b"x" * too_big, settings=("", ""))


def test_guideline_asks_only_for_inputs_still_missing(service, monkeypatch):
    client, project = service
    filename = "태양광에너지_표준설계모델_가이드라인.pdf"
    preview = client.post("/api/support/file-preview", files={"file": (filename, pdf(["capacity_kw: 9999 kW", "tilt_deg 5"]))})
    assert preview.status_code == 200 and preview.json()["kind"] == "reference"
    assert preview.json()["rows"] == []

    def search(query, view):
        assert query == "충남 예산군 예당저수지"
        assert view == (126.7, 36.5, 126.9, 36.8)
        return {"results": [{"label": "예당저수지", "latitude": 36.60, "longitude": 126.81, "kind": "place"}]}

    monkeypatch.setattr(chat_document, "search_places", search)
    url = project + "/support/document"
    first = client.post(url, json={"filename": filename, "question": "충남 예산군 예당저수지에서 1MW로 발전량과 사업성 분석해줘",
                                   "view": [126.7, 36.5, 126.9, 36.8]}).json()
    assert first["kind"] == "questions"
    assert [f["key"] for f in first["fields"]] == ["tilt"]
    assert first["values"]["target_capacity_kw"] == "1000"
    assert first["values"]["site_type"] == "floating"
    workspace = client.get(project + "/workspace").json()
    assert workspace["candidates"] == [] and workspace["designs"] == []

    payload = {"filename": filename, "values": first["values"], "missing": ["tilt"], "question": "가이드라인으로 해줘"}
    applied = client.post(url, json=payload).json()
    assert applied["kind"] == "applied"
    equipment = applied["design"]["equipment"]
    assert equipment["tilt_mode"] == "guideline" and equipment["target_capacity_kw"] == 1000
    assert client.post(url, json=payload).json()["design"]["id"] == applied["design"]["id"]


@pytest.mark.parametrize("saved_design", [True, False])
def test_guideline_applies_to_the_selected_site_in_one_request(service, saved_design):
    client, project = service
    site = client.post(project + "/candidates", json={
        "name": "선택한 지상 부지", "latitude": 36.4, "longitude": 126.5, "site_type": "land",
        "geometry": {"type": "Polygon", "coordinates": [[[126.49, 36.39], [126.51, 36.39], [126.51, 36.41],
                                                         [126.49, 36.41], [126.49, 36.39]]]},
    }).json()
    design_id = ""
    if saved_design:
        design = client.post(project + "/designs", json={"name": "저장된 설계", "candidate_id": site["id"],
                             "equipment": {"capacity_mode": "capacity", "target_capacity_kw": 750,
                                           "tilt_mode": "manual", "tilt": 18}})
        assert design.status_code == 201, design.text
        design_id = design.json()["id"]

    result = client.post(project + "/support/document", json={
        "filename": "가이드라인.pdf", "candidate_id": site["id"], "design_id": design_id,
        "view": [126.4, 36.3, 126.6, 36.5], "values": {"site_type": "floating"},
    })
    assert result.status_code == 200, result.text
    applied = result.json()
    assert applied["kind"] == ("selected" if saved_design else "applied")
    assert applied["candidate"]["id"] == site["id"] and applied["candidate"]["site_type"] == "land"
    eq = applied["design"]["equipment"]
    if saved_design:
        assert (applied["design"]["id"], eq["target_capacity_kw"], eq["tilt"]) == (design_id, 750, 18)
    else:
        assert (eq["capacity_mode"], eq["tilt_mode"]) == ("area", "guideline")


def test_document_chat_preserves_conditions_across_answers_and_rejects_region_centers(service, monkeypatch):
    client, project = service

    def search(query, view):
        assert query == "예산군"
        return {"results": [{"label": query, "latitude": 36.68, "longitude": 126.84, "kind": "region"}]}

    monkeypatch.setattr(chat_document, "search_places", search)
    url = project + "/support/document"
    values = {"tilt": "18", "module_power_w": "500"}
    first = client.post(url, json={"filename": "조건서.pdf", "values": values, "question": "예산군"}).json()
    assert [f["key"] for f in first["fields"]] == ["location"]
    assert "정확한 위치" in first["fields"][0]["message"]

    second = client.post(url, json={"filename": "조건서.pdf", "values": first["values"], "missing": ["location"],
                                   "question": "36.60, 126.81에 수상으로 해줘"}).json()
    assert [f["key"] for f in second["fields"]] == ["target_capacity_kw"]
    assert all(second["values"][key] == value for key, value in values.items())
    applied = client.post(url, json={"filename": "조건서.pdf", "values": second["values"], "missing": ["target_capacity_kw"],
                                    "question": "모듈 600장"}).json()
    equipment = applied["design"]["equipment"]
    assert (equipment["capacity_mode"], equipment["module_count"], equipment["tilt"], equipment["module_power_w"]) == ("count", 600, 18, 500)


@pytest.mark.parametrize(("question", "expected"), [
    ("예산군 예당저수지에 설치해줘", "예산군 예당저수지"),
    ("이 조건으로 탑정호에 분석해 주세요.", "탑정호"),
    ("부산 해운대", "부산 해운대"),
    ("주소: 서울 종로", "서울 종로"),
    ("세종로", "세종로"),
    ("첨부 문서로 발전량과 사업성을 분석해줘", None),
])
def test_document_chat_extracts_location_from_a_request(question, expected):
    request = chat_document.DocumentRequest(filename="guide.pdf", question=question, missing=["location"])
    assert chat_document.read_answer(request).get("address") == expected


def test_document_chat_does_not_use_coordinate_degrees_as_tilt():
    request = chat_document.DocumentRequest(filename="guide.pdf", question="위도 36.6도 경도 126.81도, 수상 500kW")
    assert chat_document.read_answer(request) == {
        "latitude": "36.6", "longitude": "126.81", "site_type": "floating", "target_capacity_kw": "500",
    }


def test_hwp_paragraph_controls():
    text = "경사각"
    units = [ord(c) for c in text] + [9, 0, 0, 0, 0, 0, 0, 0] + [ord(c) for c in "30"] + [11, 0, 0, 0, 0, 0, 0, 0, 13]
    assert doc_conditions._hwp_paragraph(struct.pack(f"<{len(units)}H", *units)) == "경사각\t30\n"


def test_conditions_citing_the_guideline_are_not_the_guideline():
    sheet = "수상태양광 설치 조건서\nK-water 「태양광에너지 표준설계모델 가이드라인」 준용\n설치장소 유형: 수상\n설비용량: 1,000 kW\n경사각: 15도"
    result = doc_conditions.extract("조건서.docx", docx(sheet), settings=("", ""))
    assert result["kind"] == "sites"
    assert result["rows"][0]["values"]["target_capacity_kw"] == "1000"
    guideline = "태양광에너지 표준설계모델 가이드라인\n" + "일반사항 목적 설계 인자를 표준화한다.\n" * 600
    assert doc_conditions.extract("본문.txt", guideline.encode(), settings=("", ""))["kind"] == "reference"
