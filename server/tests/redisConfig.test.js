const test = require("node:test");
const assert = require("node:assert/strict");

const {
    DEFAULT_WORKER_DRAIN_DELAY_SECONDS,
    DEFAULT_WORKER_STALLED_INTERVAL_MS,
    getRedisConfig,
    getWorkerOptions,
    parseRedisUrlToOptions,
    checkRedisHealth,
} = require("../configs/redis");

test("parseRedisUrlToOptions enables TLS for rediss URLs", () => {
    const options = parseRedisUrlToOptions(
        "rediss://default:secret@example.upstash.io:6379"
    );

    assert.equal(options.host, "example.upstash.io");
    assert.equal(options.port, 6379);
    assert.equal(options.username, "default");
    assert.equal(options.password, "secret");
    assert.deepEqual(options.tls, {});
});

test("getRedisConfig includes BullMQ-compatible defaults for REDIS_URL", () => {
    const config = getRedisConfig({
        REDIS_URL: "rediss://default:secret@example.upstash.io:6379",
    });

    assert.equal(config.maxRetriesPerRequest, null);
    assert.equal(config.enableReadyCheck, false);
    assert.equal(config.lazyConnect, true);
    assert.deepEqual(config.tls, {});
});

test("getWorkerOptions returns Upstash-friendly defaults and honors overrides", () => {
    assert.deepEqual(getWorkerOptions({}), {
        drainDelay: DEFAULT_WORKER_DRAIN_DELAY_SECONDS,
        stalledInterval: DEFAULT_WORKER_STALLED_INTERVAL_MS,
    });

    assert.deepEqual(
        getWorkerOptions({
            BULLMQ_DRAIN_DELAY_SECONDS: "90",
            BULLMQ_STALLED_INTERVAL_MS: "600000",
        }),
        {
            drainDelay: 90,
            stalledInterval: 600000,
        }
    );

    assert.deepEqual(
        getWorkerOptions({
            BULLMQ_DRAIN_DELAY_SECONDS: "0",
            BULLMQ_STALLED_INTERVAL_MS: "invalid",
        }),
        {
            drainDelay: DEFAULT_WORKER_DRAIN_DELAY_SECONDS,
            stalledInterval: DEFAULT_WORKER_STALLED_INTERVAL_MS,
        }
    );
});

test("checkRedisHealth reports unavailable when Redis is not configured", async () => {
    const logs = [];
    const logger = {
        info: (msg) => logs.push(msg),
        warn: (msg) => logs.push(msg),
    };

    const result = await checkRedisHealth({ env: {}, logger });

    assert.deepEqual(result, { configured: false, status: "unavailable" });
    assert.deepEqual(logs, ["Redis health: unavailable (not configured)"]);
});

