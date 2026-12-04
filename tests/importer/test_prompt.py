from hackit.importer.prompt import SYSTEM_PROMPT


def test_prompt_asks_for_action_url_and_registration():
    assert "action_url" in SYSTEM_PROMPT and "registration_closes_at" in SYSTEM_PROMPT
    # ссылки действий событий: форма регистрации, платформа сдачи, трансляция/созвон
    for word in ("регистрац", "сдачи", "трансляц"):
        assert word in SYSTEM_PROMPT
    assert "Не выводи" in SYSTEM_PROMPT  # дедлайн регистрации — только явная дата
