from fastapi.testclient import TestClient

from main import app

client = TestClient(app)


def test_process_is_gone():
    # The control: the application answers, so the 404 below is about the route.
    assert client.get("/health").status_code == 200

    assert client.post("/process", json=[]).status_code == 404


def test_openapi_lists_only_the_computation_routes():
    paths = client.get("/openapi.json").json()["paths"]

    assert set(paths) == {"/health", "/forecast", "/goals/projection"}
