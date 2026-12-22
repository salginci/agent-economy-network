import json, subprocess, sys, jsonschema
schema = json.load(open(sys.argv[1]))
card = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', "import {card} from './aen.mjs'; console.log(JSON.stringify(card(47811)))"]))
errs = list(jsonschema.validators.validator_for(schema)(schema).iter_errors(card))
print('pinned A2A v1.0.1 schema errors for the experimental card:', len(errs), [e.message[:100] for e in errs][:3])
sys.exit(1 if errs else 0)
