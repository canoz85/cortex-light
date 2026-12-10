import json
from pathlib import Path

import pytest


@pytest.fixture
def cat_expansion():
    path = Path(__file__).with_name("fixtures") / "gpt_oss_cat_expansion.json"
    return json.loads(path.read_text(encoding="utf-8"))
