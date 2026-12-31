import json

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import support_chat


def client():
    app = FastAPI()
    app.include_router(support_chat.router)
    return TestClient(app)


def test_multiturn_chat_only_sends_file_summary(monkeypatch):
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("test-key", "test-model"))
    monkeypatch.setattr(support_chat, "has_capacity", lambda: True)

    def respond(request):
        assert request.headers["x-goog-api-key"] == "test-key"
        payload = json.loads(request.content)
        assert [t["role"] for t in payload["contents"]] == ["user", "model", "user"]
        previous = json.loads(payload["contents"][0]["parts"][0]["text"])
        assert previous["csv"] == {"headers": ["시간", "생산량", "설비"], "row_count": 1}
        return httpx.Response(200, json={"candidates": [{"finishReason": "STOP",
            "content": {"parts": [{"text": "측정시각에 시간 열을 지정하세요."}]}}]})

    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(respond), **kw))
    reply = client().post("/api/support/chat", json={
        "question": "측정시각은 어느 열인가요?", "screen": "validation", "history": [{
            "question": "어떻게 올리나요?", "screen": "start", "answer": "열 매핑을 확인하세요.",
            "csv": {"headers": ["시간", "생산량", "설비"], "row_count": 1, "rows": ["private-value"]},
        }],
    })
    assert reply.json() == {"source": "gemini", "answer": "측정시각에 시간 열을 지정하세요."}


def test_offline_chat_covers_files_and_current_screen(monkeypatch):
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("", ""))
    with client() as api:
        for question, snippet in [("어떤 파일이 필요한가요?", "파일 없이"),
                                  ("규제 판정은 어디서 보나요?", "입지 1차 판정"),
                                  ("이 화면은 뭔가요?", "PDF 저장")]:
            result = api.post("/api/support/chat", json={"screen": "report", "question": question}).json()
            assert result["source"] == "guide" and snippet in result["answer"]
        assert api.post("/api/support/chat", json={"screen": "report", "question": "  "}).status_code == 422


def test_chat_distinguishes_analysis_requests_from_help(monkeypatch):
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("", ""))
    with client() as api:
        for question, use_current in [("사업성 예측까지 해줘", True),
                                      ("예산군 예당저수지에서 발전량과 사업성을 분석해줘", False)]:
            reply = api.post("/api/support/chat", json={"screen": "step1", "question": question}).json()
            assert reply["analysis"] == {"use_current": use_current}
        help_reply = api.post("/api/support/chat", json={"screen": "step6", "question": "사업성은 어떻게 계산해?"}).json()
        assert "analysis" not in help_reply


PLACE = {"id": "kakao-1", "label": "한신아파트 · 경기 안양시 만안구 박달로", "latitude": 37.39, "longitude": 126.91,
         "bbox": [126.906, 37.387, 126.914, 37.393], "source": "kakao", "kind": "place"}


def test_model_place_request_searches_the_map(monkeypatch):
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("test-key", "test-model"))
    monkeypatch.setattr(support_chat, "has_capacity", lambda: True)
    searched = []

    def search(query, view=None):
        searched.append(query)
        return {"results": [PLACE], "provider": "kakao", "warning": None, "attribution": ""}

    def respond(request):
        payload = json.loads(request.content)
        assert payload["tools"][0]["functionDeclarations"][0]["name"] == "find_place"
        return httpx.Response(200, json={"candidates": [{"finishReason": "STOP", "content": {"parts": [
            {"functionCall": {"name": "find_place", "args": {"query": " 박달2동  한신아파트 "}}}]}}]})

    monkeypatch.setattr(support_chat, "search_places", search)
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(respond), **kw))
    reply = client().post("/api/support/chat", json={"screen": "step1", "question": "너가 직접 지도에서 찾아줘"}).json()
    assert searched == ["박달2동 한신아파트"]
    assert reply["source"] == "gemini" and reply["place"]["results"] == [PLACE]
    assert "한신아파트" in reply["answer"] and "다음 · 설계 조건 입력" in reply["answer"]


def test_offline_place_request_reports_missing_search(monkeypatch):
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("", ""))
    monkeypatch.delenv("GEOCODING_PROVIDER", raising=False)
    reply = client().post("/api/support/chat", json={
        "screen": "step1", "question": "나 그럼 박달2동 한신아파트에 설치했을때로 가정해서 진행해줘"}).json()
    assert reply["place"]["query"] == "박달2동 한신아파트" and reply["place"]["results"] == []
    assert "찾지 못했습니다" in reply["answer"] and "카카오 API 키" in reply["answer"]
    guide = client().post("/api/support/chat", json={"screen": "step1", "question": "이 화면에서 무엇을 하면 되나요?"}).json()
    assert "place" not in guide


def test_place_query_extraction():
    assert support_chat.place_query("안양시 만안구 박달동 한신아파트로 해줘") == "안양시 만안구 박달동 한신아파트"
    assert support_chat.place_query("예당저수지 찾아줘") == "예당저수지"
    assert support_chat.place_query("공사비 단가 입력은 어디서 하나요") is None


SITE = {"name": "예당저수지", "latitude": 36.6033, "longitude": 126.8075, "geometry": None, "site_type": "floating"}
REVIEW = {"overall": "HOLD", "overall_label": "판정 보류 · 12개 항목 중 8개 미판정", "items": [
    {"id": 6, "name": "하천구역·수면", "result": "CONSULT", "label": "기관 협의·심의 필요", "reason": "점용 허가가 필요합니다. 추가 설명."},
    {"id": 3, "name": "군사시설보호구역", "result": "UNJUDGED", "label": "미판정", "reason": ""}]}


def test_risk_question_answers_about_the_open_site(monkeypatch, tmp_path):
    from app import site_context
    from app.store import LocalRepository
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("test-key", "test-model"))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: (_ for _ in ()).throw(AssertionError("모델을 부르지 않는다")))
    monkeypatch.setattr(support_chat, "search_places", lambda *args: (_ for _ in ()).throw(AssertionError("장소를 찾지 않는다")))
    monkeypatch.setattr(site_context.siting_review, "review", lambda *args: REVIEW)
    app = FastAPI()
    app.include_router(support_chat.router)
    app.state.repo = repo = LocalRepository(tmp_path / "chat.sqlite3")
    repo.put("candidates", {**SITE, "id": "c", "project_id": "p", "updated_at": "2026-12-01"})
    repo.put("designs", {"id": "d", "candidate_id": "c", "project_id": "p", "updated_at": "2026-12-01"})
    repo.put("runs", {"id": "r", "design_id": "d", "project_id": "p", "status": "completed", "created_at": "2026-12-02",
                      "snapshot": {"design": {"name": "기본안", "costs": {}}}, "result": {
                          "capacity_dc_kw": 1000, "annual_kwh": 1.2e6, "energy_basis": "physics", "stress": [],
                          "economics": {"bc": .94, "npv": -1e8, "capex": 1.5e9, "required_price_per_kwh": 160, "effective_price_per_kwh": 150}}})
    http = TestClient(app)
    for question in ("이 후보지의 위험은 뭐야?", "예당저수지 위험 알려줘", "여기 문제점이 있어?"):
        reply = http.post("/api/support/chat", json={"screen": "step6", "question": question, "candidate_id": "c", "design_id": "d"}).json()
        assert reply["source"] == "site" and "place" not in reply
        for text in ("‘예당저수지’", "판정 보류", "점용 허가가 필요합니다", "군사시설보호구역", "B/C 0.94", "160원"):
            assert text in reply["answer"]
    unsaved = http.post("/api/support/chat", json={"screen": "step1", "question": "이 부지 위험해?", "site": SITE}).json()
    assert "아직 완료된 분석이 없어" in unsaved["answer"]
    repo.close()


def test_open_site_is_given_to_the_model_without_coordinates(monkeypatch):
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("test-key", "test-model"))
    monkeypatch.setattr(support_chat, "has_capacity", lambda: True)
    sent = []

    def respond(request):
        sent.append(json.loads(request.content)["systemInstruction"]["parts"][0]["text"])
        return httpx.Response(200, json={"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "답변"}]}}]})

    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(respond), **kw))
    client().post("/api/support/chat", json={"screen": "step1", "question": "이 부지는 어떤 유형이야?", "site": SITE})
    assert "후보지 이름: 예당저수지" in sent[0] and "36.60" not in sent[0]
    client().post("/api/support/chat", json={"screen": "step1", "question": "안녕"})
    assert "지금 화면에 열린" not in sent[1]
