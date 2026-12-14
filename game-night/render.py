"""Render CloudFormation's inline Lambda code from the locally tested source."""
import json
from pathlib import Path

root = Path(__file__).resolve().parent
spec = json.loads((root / 'template.json').read_text())
spec['Resources']['Page']['Properties']['Code']['ZipFile'] = (root / 'index.js').read_text()
print(json.dumps(spec))
