"""Compare the shipped scorer with FIRST's pinned complete validation datasets.

Usage: python tools/check_cvss4_reference.py /path/to/cvss-resources [--output receipt.json]
This is an offline qualification, not an API call. Source datasets are not trusted
until all pinned hashes match. The small committed CI fixture is checked separately.
"""

import argparse
import ast
import hashlib
import json
from pathlib import Path
import subprocess
import sys


COMMIT = "d766d0c8ab4368b67bf27dd0e411eb481f05fdbb"
HASHES = {
    "reference-vectors": "fdcb3de3485354ff36577b41b2fcf7f8056785fb6d6bf6c6eed97e7d3bc934bf",
    "reference-scores": "3b60f12899249bf8b48e01ff0aba451f052a836b22c6a3ffd880b7a5cc2fea4f",
    "macro-scores": "b55926940d4fbb073a0d30a98d6983de93f4542209eee936a671713387f92213",
    "base-threat-scores": "2695a9b8664608dbf589d48cc8f5cb3f136c7a20d180fa8a54787810c2566ba3",
}
NODE_CHECK = """
const {createInterface}=require('node:readline');
const {score}=require(process.argv[1]);
const sets={},failures=[];
(async()=>{
  for await (const line of createInterface({input:process.stdin})) {
    const [set,number,vector,expected]=JSON.parse(line);
    const counts=sets[set] ??= {total:0,valid:0,invalid:0,passed:0};
    counts.total++;counts[expected===null?'invalid':'valid']++;
    let actual;
    try {actual=score(vector);} catch(error) {actual=error.message;}
    if(actual===expected)counts.passed++;
    else if(failures.length<20)failures.push({set,line:number,vector,expected,actual});
  }
  const passed=Object.values(sets).every(set=>set.total===set.passed);
  console.log(JSON.stringify({passed,sets,failures,node:process.version},null,2));
  if(!passed)process.exitCode=1;
})();
"""


def rows(root, name):
    vectors = (root / "reference-vectors").read_text().splitlines() if name == "reference-scores" else None
    lines = (root / name).read_text().splitlines()
    if vectors is not None and len(vectors) != len(lines):
        raise ValueError("Reference vectors and scores have different lengths")
    for number, line in enumerate(lines, 1):
        if line == "Invalid vector string":
            if vectors is None:
                raise ValueError(f"Missing vector for invalid entry {name}:{number}")
            yield [name, number, vectors[number - 1], None]
        else:
            record = ast.literal_eval(line)
            expected = record["score"] if isinstance(record["score"], (int, float)) else None
            if expected is not None and vectors is not None and record["vector"] != vectors[number - 1]:
                raise ValueError(f"Reference vector mismatch: {number}")
            # The upstream API URL-decodes some invalid fuzz inputs. Check the
            # raw submitted string too; both must be rejected, never normalized.
            if vectors is not None and record["vector"] != vectors[number - 1]:
                yield ["reference-raw-invalid", number, vectors[number - 1], None]
            yield [name, number, record["vector"], expected]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("resources", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    root = args.resources / "vectorFiles"
    for name, digest in HASHES.items():
        if hashlib.sha256((root / name).read_bytes()).hexdigest() != digest:
            raise ValueError(f"Pinned FIRST validation hash mismatch: {name}")
    vendor = Path(__file__).resolve().parents[1] / "docs/vendor/cvss4.js"
    process = subprocess.Popen(["node", "-e", NODE_CHECK, str(vendor)], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, text=True, encoding="utf-8")
    try:
        for name in ("macro-scores", "reference-scores", "base-threat-scores"):
            for record in rows(root, name):
                process.stdin.write(json.dumps(record, separators=(",", ":")) + "\n")
        process.stdin.close()
        receipt = json.loads(process.stdout.read())
        process.wait()
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    receipt.update({
        "source": f"https://github.com/FIRSTdotorg/cvss-resources/tree/{COMMIT}/vectorFiles",
        "sourceHashes": HASHES,
        "scorerSha256": hashlib.sha256(vendor.read_bytes()).hexdigest(),
    })
    output = json.dumps(receipt, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(output, encoding="utf-8", newline="\n")
    print(output, end="")
    return process.returncode


if __name__ == "__main__":
    sys.exit(main())
