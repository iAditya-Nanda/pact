import os
import pytest
from agent.db.connection import db_manager
from agent.db.schema import init_database, seed_mock_data
from agent.engine.config import engine_config


@pytest.fixture(autouse=True, scope="session")
def setup_test_db():
    init_database(db_manager)
    seed_mock_data(db_manager)
    yield


@pytest.fixture(autouse=True, scope="session")
def isolate_live_llm_in_tests():
    """
    Keep pytest fast and deterministic offline by default even when .env has a live
    OpenRouter key. Set PACT_LIVE_LLM_TESTS=1 to run tests against live Tier B APIs.
    """
    if os.getenv("PACT_LIVE_LLM_TESTS") == "1":
        yield
        return

    original_key = engine_config.tier_b_api_key
    engine_config.tier_b_api_key = None
    try:
        yield
    finally:
        engine_config.tier_b_api_key = original_key
