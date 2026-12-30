import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app import support_chat
from app.main import create_app
from app.store import LocalRepository

LAT, LON = 37.39, 126.95
ROOF = {"type": "Polygon", "coordinates": [[[LON, LAT], [LON + .0006, LAT], [LON + .0006, LAT + .0005],
                                            [LON, LAT + .0005], [LON, LAT]]]}


@pytest.fixture
def service(tmp_path):
    repo = LocalRepository(tmp_path / "design.sqlite3")
    with TestClient(create_app(repo, seed=False)) as client:
        project = client.post("/api/projects", json={"name": "설계"}).json()["id"]
        yield client, f"/api/projects/{project}"
    repo.close()


def site(client, project, **extra):
    body = {"name": "옥상", "latitude": LAT + .00025, "longitude": LON + .0003, "site_type": "building", **extra}
    return client.post(project + "/candidates", json=body).json()


def test_recommend_uses_guideline_values_and_boundary(service):
    client, project = service
    roof = site(client, project, geometry=ROOF)
    reply = client.post(project + "/support/design", json={"candidate_id": roof["id"], "mode": "recommend"}).json()
    equipment = reply["design"]["equipment"]
    assert reply["kind"] == "applied" and reply["design"]["name"] == "챗봇 추천안"
    assert (equipment["capacity_mode"], equipment["area_use_pct"]) == ("area", 65)
    assert (equipment["tilt_mode"], equipment["azimuth"], equipment["module_preset"]) == ("guideline", 180, "hdhes_t440nf")
    assert reply["design"]["costs"]["civil"] == 0
    assert "경사각 30°" in reply["summary"] and "정남" in reply["summary"] and "모듈 479장" in reply["summary"]
    workspace = client.get(project + "/workspace").json()
    assert [d["id"] for d in workspace["designs"]] == [reply["design"]["id"]]


def test_change_keeps_current_design_and_marks_requested_values(service):
    client, project = service
    roof = site(client, project, geometry=ROOF)
    first = client.post(project + "/support/design", json={"candidate_id": roof["id"]}).json()["design"]
    reply = client.post(project + "/support/design", json={
        "candidate_id": roof["id"], "design_id": first["id"], "mode": "change",
        "values": {"tilt": "20", "fixed_price": "160원/kWh"}}).json()
    assert reply["design"]["name"] == "챗봇 수정안"
    assert (reply["design"]["equipment"]["tilt_mode"], reply["design"]["equipment"]["tilt"]) == ("manual", 20)
    assert reply["design"]["finance"]["fixed_price"] == 160
    assert "경사각 20° (요청값)" in reply["summary"] and "판매단가 160원/kWh (요청값)" in reply["summary"]


def test_point_site_capacity_and_bad_requests(service):
    client, project = service
    point = site(client, project, site_type="land")
    reply = client.post(project + "/support/design", json={"candidate_id": point["id"],
                                                           "values": {"target_capacity_kw": "500"}}).json()
    assert reply["design"]["equipment"]["target_capacity_kw"] == 500
    assert "목표 설비용량 500 kW" in reply["summary"]
    missing = client.post(project + "/support/design", json={"candidate_id": "nope"})
    assert missing.status_code == 422 and "후보지를 찾을 수 없습니다" in missing.json()["detail"]
    bad = client.post(project + "/support/design", json={"candidate_id": point["id"], "values": {"tilt": "많이"}})
    assert bad.status_code == 422 and bad.json()["detail"].startswith("경사각")
    unknown = client.post(project + "/support/design", json={"candidate_id": point["id"], "values": {"module_preset": "x"}})
    assert unknown.status_code == 422


def chat_client():
    from fastapi import FastAPI
    app = FastAPI()
    app.include_router(support_chat.router)
    return TestClient(app)


def test_model_set_design_call_is_returned_to_the_app(monkeypatch):
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("test-key", "test-model"))
    monkeypatch.setattr(support_chat, "has_capacity", lambda: True)

    def respond(request):
        payload = json.loads(request.content)
        names = [f["name"] for f in payload["tools"][0]["functionDeclarations"]]
        assert names == ["find_place", "set_design"]
        return httpx.Response(200, json={"candidates": [{"finishReason": "STOP", "content": {"parts": [
            {"functionCall": {"name": "set_design", "args": {"mode": "recommend", "values": {"tilt": "25", "bogus": "1"}}}}]}}]})
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(respond), **kw))
    reply = chat_client().post("/api/support/chat", json={"screen": "step1", "question": "알아서 괜찮게 설정해줘"}).json()
    assert reply["design"] == {"mode": "recommend", "values": {"tilt": "25"}}
    assert reply["source"] == "gemini"


@pytest.mark.parametrize("question,expected", [
    ("아니 너가 알아서 괜찮은 조건에 맞게 설정해주고 그 설정 내용을 알려줘", {"mode": "recommend", "values": {}}),
    ("경사각을 20도로 바꿔줘", {"mode": "change", "values": {"tilt": "20"}}),
    ("설비용량 1.5MW로 설정해줘", {"mode": "change", "values": {"target_capacity_kw": "1500"}}),
    ("설계 조건은 어떻게 설정하나요?", None),
    ("한신아파트 찾아줘", None),
], ids=["recommend", "tilt", "capacity", "how-to", "place"])
def test_offline_design_requests(monkeypatch, question, expected):
    monkeypatch.setattr(support_chat, "chat_settings", lambda: ("", ""))
    assert support_chat.design_request(question) == expected
    if expected:
        reply = chat_client().post("/api/support/chat", json={"screen": "step1", "question": question}).json()
        assert reply["design"] == expected and reply["source"] == "guide"
