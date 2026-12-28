const test = require('node:test');
const assert = require('node:assert/strict');

const { createOtpLimiter } = require('../middlewares/otpRateLimiters');

const makeResponse = () => ({
    statusCode: 200,
    headers: {},
    body: null,
    set(name, value) {
        if (typeof name === 'object') Object.assign(this.headers, name);
        else this.headers[name] = value;
        return this;
    },
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    },
});

test('OTP limiter uses atomic Redis counters and rejects requests over the limit', async (t) => {
    const originalLimit = process.env.TEST_OTP_RATE_LIMIT;
    process.env.TEST_OTP_RATE_LIMIT = '2';
    t.after(() => {
        if (originalLimit === undefined) delete process.env.TEST_OTP_RATE_LIMIT;
        else process.env.TEST_OTP_RATE_LIMIT = originalLimit;
    });

    let count = 0;
    let redisKey;
    let luaScript;
    const client = {
        eval: async (script, keyCount, key, periodMs) => {
            luaScript = script;
            redisKey = key;
            assert.equal(keyCount, 1);
            assert.equal(periodMs, 60000);
            count += 1;
            return [count, 30000];
        },
    };
    const limiter = createOtpLimiter('TEST_OTP_RATE_LIMIT', 5, 'verify', {
        client,
        periodMs: 60000,
        keyPrefix: 'test-prefix',
    });
    let continued = 0;

    for (let index = 0; index < 3; index += 1) {
        const res = makeResponse();
        await limiter({ ip: '203.0.113.4' }, res, () => {
            continued += 1;
        });
        if (index < 2) assert.equal(res.statusCode, 200);
        else {
            assert.equal(res.statusCode, 429);
            assert.equal(res.headers['Retry-After'], '30');
        }
    }

    assert.equal(continued, 2);
    assert.match(luaScript, /INCR/);
    assert.match(luaScript, /PEXPIRE/);
    assert.match(redisKey, /^test-prefix:otp-rate-limit:verify:[a-f0-9]{64}$/);
    assert.doesNotMatch(redisKey, /203\.0\.113\.4/);
});

test('OTP limiter fails closed if Redis is missing or unavailable', async (t) => {
    const missingLimiter = createOtpLimiter('TEST_OTP_RATE_LIMIT', 5, 'request', {
        client: null,
    });
    const missingResponse = makeResponse();
    await missingLimiter({ ip: '127.0.0.1' }, missingResponse, () => {
        assert.fail('must not continue without Redis');
    });
    assert.equal(missingResponse.statusCode, 503);

    const originalError = console.error;
    console.error = () => {};
    t.after(() => {
        console.error = originalError;
    });
    const unavailableLimiter = createOtpLimiter('TEST_OTP_RATE_LIMIT', 5, 'request', {
        client: { eval: async () => { throw new Error('connection failed'); } },
    });
    const unavailableResponse = makeResponse();
    await unavailableLimiter({ ip: '127.0.0.1' }, unavailableResponse, () => {
        assert.fail('must not continue when Redis is unavailable');
    });
    assert.equal(unavailableResponse.statusCode, 503);
});
