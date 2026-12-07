"""Render CloudFormation YAML with project code as a quoted inline ZIP source."""
import json
from pathlib import Path

root = Path(__file__).resolve().parent
print((root / 'stack.yaml').read_text().replace('__BOARD_SOURCE__', json.dumps((root / 'board.py').read_text())))
