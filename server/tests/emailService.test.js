const test = require('node:test');
const assert = require('node:assert/strict');

const sendEmail = require('../services/emailService');

const originalEnv = {
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    BREVO_SENDER_EMAIL: process.env.BREVO_SENDER_EMAIL,
    BREVO_SENDER_NAME: process.env.BREVO_SENDER_NAME,
};

test.beforeEach(() => {
    process.env.BREVO_API_KEY = 'test-key';
    process.env.BREVO_SENDER_EMAIL = 'sender@example.com';
    process.env.BREVO_SENDER_NAME = 'Default Sender';
});

test.after(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

test('sendEmail posts a mapped message through the Brevo HTTPS API', async () => {
    let request;
    const result = await sendEmail({
        from: '"DevDash Security" <sender@example.com>',
        to: [{ email: 'user@example.com', name: 'User' }],
        cc: 'copy@example.com',
        replyTo: 'reply@example.com',
        subject: 'Your code',
        text: 'Code',
        html: '<p>Code</p>',
    }, {
        fetchImpl: async (url, options) => {
            request = { url, options };
            return { ok: true, status: 201, text: async () => '{"messageId":"test-id"}' };
        },
    });

    assert.equal(request.url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['api-key'], 'test-key');
    assert.deepEqual(JSON.parse(request.options.body), {
        sender: { name: 'DevDash Security', email: 'sender@example.com' },
        to: [{ email: 'user@example.com', name: 'User' }],
        subject: 'Your code',
        htmlContent: '<p>Code</p>',
        textContent: 'Code',
        cc: [{ email: 'copy@example.com' }],
        replyTo: { email: 'reply@example.com' },
    });
    assert.deepEqual(result, { messageId: 'test-id' });
});

test('sendEmail reports invalid credentials without exposing response details', async () => {
    await assert.rejects(
        sendEmail({ to: 'user@example.com', subject: 'Test' }, {
            fetchImpl: async () => ({
                ok: false,
                status: 401,
                text: async () => '{"message":"secret response"}',
            }),
        }),
        (error) => error.statusCode === 401
            && /credentials/.test(error.message)
            && !error.message.includes('secret response')
            && !error.message.includes('test-key')
    );
});

test('sendEmail times out without leaking fetch errors', async () => {
    await assert.rejects(
        sendEmail({ to: 'user@example.com', subject: 'Test' }, {
            timeoutMs: 5,
            fetchImpl: (_url, { signal }) => new Promise((resolve, reject) => {
                signal.addEventListener('abort', () => reject(new Error('request aborted')), { once: true });
            }),
        }),
        /timed out/
    );
});

test('sendEmail rejects invalid recipient data and missing configuration', async () => {
    await assert.rejects(
        sendEmail({ subject: 'Test' }),
        /'to' is required/
    );

    delete process.env.BREVO_API_KEY;
    await assert.rejects(
        sendEmail({ to: 'user@example.com', subject: 'Test' }),
        /BREVO_API_KEY/
    );
});
