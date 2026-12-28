const test = require("node:test");
const assert = require("node:assert/strict");

const {
    getAllowedOrigins,
    requestIdMiddleware,
} = require("../middlewares/httpMiddlewares");

test("production origins are explicit and do not trust hosting-provider suffixes", () => {
    assert.deepEqual(
        getAllowedOrigins({
            NODE_ENV: "production",
            CLIENT_URL: "https://app.example.com/",
            CORS_ALLOWED_ORIGINS: "https://admin.example.com, https://app.example.com",
        }),
        [
            "https://app.example.com",
            "https://admin.example.com",
            "https://project-management-system-sand.vercel.app",
        ]
    );
});

test("development origins include local Vite defaults", () => {
    const origins = getAllowedOrigins({ NODE_ENV: "development" });
    assert.ok(origins.includes("http://localhost:5173"));
    assert.ok(origins.includes("http://127.0.0.1:5173"));
});

test("request IDs accept safe upstream IDs and replace malformed values", () => {
    const run = (suppliedId) => {
        const headers = {};
        const req = { get: () => suppliedId };
        const res = { setHeader: (name, value) => { headers[name] = value; } };
        let continued = false;
        requestIdMiddleware(req, res, () => { continued = true; });
        return { req, headers, continued };
    };

    const trusted = run("edge-req.123");
    assert.equal(trusted.req.requestId, "edge-req.123");
    assert.equal(trusted.headers["X-Request-Id"], "edge-req.123");
    assert.equal(trusted.continued, true);

    const generated = run("malicious\r\nheader");
    assert.match(generated.req.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(generated.headers["X-Request-Id"], generated.req.requestId);
});
