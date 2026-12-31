"""Check the Unity HTTP transport against the gateway, also in public CI without Unity."""
import argparse
import http.client
import json
from pathlib import Path
import re
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[2]
UNITY = Path("spellsource-client/src/unity")
CONTRACT = Path(__file__).with_name("unity-headers.json")
POLICY = ROOT / "spellsource-graphql/src/browser-cors.json"
BASELINE = {"accept", "authorization", "content-type", "uber-trace-id", "traceparent"}
REFRESH = "Stage the Unity pin and run python3 tools/webgl/check_cors.py --update"


def unity_headers(transport, tracing):
    """Read the WebGL request and the tracing delegate that calls SetRequestHeader."""
    # Strip comments without eating // in string literals.
    source = re.sub(r'"(?:\\.|[^"\\])*"|//[^\n]*|/\*.*?\*/',
                    lambda m: m[0] if m[0].startswith('"') else ' ', transport + "\n" + tracing, flags=re.S)
    constants = dict(re.findall(r'\bconst\s+string\s+(\w+)\s*=\s*"([^"]+)"\s*;', source))
    if not re.search(r'\bUnityTracing\s*\.\s*InjectHeaders\s*\(', transport):
        raise ValueError("WebGL trace injection changed. Check how the transport sets its headers.")
    headers = set()
    for call in re.finditer(r'\b(?:SetRequestHeader|setHeader)\s*\(', source):
        arg = re.match(r'\s*(?:"([^"]+)"|(?:UnityTracing\.)?(\w+))\s*,', source[call.end():])
        name = arg and (arg[1] or constants.get(arg[2]))
        if not name or not re.fullmatch(r"[a-zA-Z0-9-]+", name):
            raise ValueError("Cannot resolve Unity request header. Use a literal or a const string in the transport.")
        headers.add(name.lower())
    if not BASELINE <= headers:
        raise ValueError("Unity request or tracing code changed. Review WebGL header extraction before release.")
    return sorted(headers)


def check_contract(contract, revision, policy):
    if contract["unityRevision"] != revision:
        raise ValueError(f"Unity header list is stale for {revision}. {REFRESH}")
    if not BASELINE <= set(contract["headers"]):
        raise ValueError(f"Incomplete Unity header list. {REFRESH}")
    if "https://spellsource.com" not in policy["origins"] or "*" in policy["origins"]:
        raise ValueError("GraphQL needs an explicit origin for https://spellsource.com")
    check_headers("GraphQL gateway", contract["headers"], policy["requestHeaders"])


def check_headers(target, requested, allowed):
    allowed = {h.strip().lower() for h in allowed}
    if "*" in allowed:
        raise ValueError(f"{target} must use an explicit list of request headers")
    missing = set(requested) - allowed
    if missing:
        raise ValueError(f"{target} blocks Unity headers: {', '.join(sorted(missing))}. "
                         "Review spellsource-graphql/src/browser-cors.json before releasing the player.")


def check_live(origin, route, headers):
    # Never forward credentials, follow redirects, or send an actual game request.
    connection = http.client.HTTPSConnection("graphql.spellsource.com", timeout=12)
    try:
        connection.request("OPTIONS", route, headers={
            "Origin": origin, "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": ", ".join(headers),
        })
        response = connection.getresponse()
        target = f"{origin} -> {route}"
        if response.status != 204:
            raise ValueError(f"{target} preflight returned HTTP {response.status}")
        if route == "/graphql":
            if (response.getheader("Access-Control-Allow-Origin") != origin or
                    response.getheader("Access-Control-Allow-Credentials") != "true"):
                raise ValueError(f"{target} does not allow credentialed requests")
        elif response.getheader("Access-Control-Allow-Origin") not in (origin, "*"):
            raise ValueError(f"{target} does not allow trace uploads")
        if "POST" not in [m.strip() for m in response.getheader("Access-Control-Allow-Methods", "").split(",")]:
            raise ValueError(f"{target} does not allow POST")
        check_headers(target, headers, response.getheader("Access-Control-Allow-Headers", "").split(","))
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--unity-root", type=Path, default=ROOT / UNITY)
    parser.add_argument("--update", action="store_true", help="Record header names from the staged Unity revision")
    parser.add_argument("--live", action="store_true", help="Also preflight the deployed gateway")
    parser.add_argument("--player-revision", help="Check a WebGL build manifest instead of the git index")
    args = parser.parse_args()
    args.unity_root = args.unity_root.resolve()
    revision = args.player_revision or subprocess.check_output(
        ["git", "rev-parse", "--verify", f":{UNITY}"], cwd=ROOT, text=True).strip()
    policy = json.loads(POLICY.read_text())
    scripts = args.unity_root / "Assets/Scripts"
    transport = scripts / "UnityWebRequestGraphQLConnection.cs"
    tracing = scripts / "UnityTracing.cs"
    headers = None
    if args.update or scripts.is_dir() or (args.unity_root / ".git").exists():
        headers = unity_headers(transport.read_text(), tracing.read_text())
    if args.update:
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=args.unity_root, text=True).strip()
        if head != revision:
            raise ValueError(f"Unity checkout {head} differs from staged revision {revision}")
        subprocess.run(["git", "diff", "--quiet", "HEAD", "--", str(transport), str(tracing)],
                       cwd=args.unity_root, check=True)
        CONTRACT.write_text(json.dumps({"unityRevision": head, "headers": headers}, indent=2) + "\n")
    contract = json.loads(CONTRACT.read_text())
    check_contract(contract, revision, policy)
    if headers is not None and headers != contract["headers"]:
        raise ValueError(f"Unity request headers changed to {headers}. {REFRESH}")
    if args.live:
        for origin in policy["origins"]:
            for route in ("/graphql", "/graphql/traces"):
                check_live(origin, route, contract["headers"])
    target = " and deployed gateway" if args.live else ""
    print(f"[webgl-cors] Unity {revision[:8]} matches gateway policy{target}: {', '.join(contract['headers'])}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, http.client.HTTPException, subprocess.CalledProcessError) as error:
        sys.exit(f"[webgl-cors] {error}")
