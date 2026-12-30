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
