from tcg_service.domain.entities.task import WorkerRole


def test_each_role_has_its_own_stream_and_group() -> None:
    assert [(role.stream, role.consumer_group) for role in WorkerRole] == [
        ("tcg:tasks:api", "tcg-api-workers"),
        ("tcg:tasks:scraping", "tcg-scraping-workers"),
    ]
