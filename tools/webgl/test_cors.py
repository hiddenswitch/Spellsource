import unittest
from unittest.mock import Mock, patch

from tools.webgl import check_cors as cors


TRANSPORT = '''
    // request.SetRequestHeader("Ignored", "1");
    request.SetRequestHeader("Content-Type", "application/json");
    request.SetRequestHeader(
        "Accept", mime);
    request.SetRequestHeader("Authorization", token);
    UnityTracing.InjectHeaders(request, context);
'''
TRACING = '''
    public const string TraceParentHeader = "traceparent";
    public const string UberTraceIdHeader = "uber-trace-id";
    setHeader(TraceParentHeader, ctx.ToTraceParent());
    setHeader(UberTraceIdHeader, ctx.ToUberTraceId());
'''


class WebglCorsTests(unittest.TestCase):
    def setUp(self):
        headers = cors.unity_headers(TRANSPORT, TRACING)
        self.contract = {"unityRevision": "a" * 40, "headers": headers}
        self.origin = "https://spellsource.com"
        self.policy = {"origins": [self.origin], "requestHeaders": [h.upper() for h in headers]}

    def check(self):
        cors.check_contract(self.contract, "a" * 40, self.policy)

    def test_original_missing_jaeger_header_fails(self):
        self.check()
        self.policy["requestHeaders"].remove("UBER-TRACE-ID")
        with self.assertRaisesRegex(ValueError, "blocks Unity headers: uber-trace-id"):
            self.check()

    def test_new_unity_headers_require_review_including_injected_constants(self):
        self.contract["headers"] = cors.unity_headers(
            TRANSPORT + 'request.SetRequestHeader("X-Player", value);',
            TRACING + 'const string Extra = "X-Trace"; setHeader(Extra, value);')
        with self.assertRaisesRegex(ValueError, "x-player, x-trace"):
            self.check()

    def test_cannot_silently_skip_dynamic_headers_or_stale_private_source(self):
        with self.assertRaisesRegex(ValueError, "Cannot resolve"):
            cors.unity_headers(TRANSPORT + 'request.SetRequestHeader(headers[i], value);', TRACING)
        with self.assertRaisesRegex(ValueError, "stale"):
            cors.check_contract(self.contract, "b" * 40, self.policy)
        self.contract["headers"].remove("authorization")
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            self.check()

    def test_wildcards_do_not_approve_a_credentialed_request(self):
        for field in ("origins", "requestHeaders"):
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "explicit"):
                cors.check_contract(self.contract, "a" * 40, {**self.policy, field: ["*"]})

    @patch("http.client.HTTPSConnection")
    def test_live_preflight_checks_response_not_only_status(self, client):
        response = Mock(status=204)
        client.return_value.getresponse.return_value = response
        fields = {"Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Origin": self.origin,
                  "Access-Control-Allow-Credentials": "true", "Access-Control-Allow-Headers": "Authorization"}
        response.getheader.side_effect = fields.get
        with self.assertRaisesRegex(ValueError, "uber-trace-id"):
            cors.check_live(self.origin, "/graphql", self.contract["headers"])
        fields["Access-Control-Allow-Headers"] = ", ".join(self.policy["requestHeaders"])
        cors.check_live(self.origin, "/graphql", self.contract["headers"])
        fields["Access-Control-Allow-Origin"] = "*"
        cors.check_live(self.origin, "/graphql/traces", self.contract["headers"])
        with self.assertRaisesRegex(ValueError, "credentialed"):
            cors.check_live(self.origin, "/graphql", self.contract["headers"])
        response.status = 301
        with self.assertRaisesRegex(ValueError, "301"):
            cors.check_live(self.origin, "/graphql", self.contract["headers"])
