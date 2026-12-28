const test = require('node:test');
const assert = require('node:assert/strict');

const { assertEmailConfig, getSenderAddress } = require('../configs/emailConfig');

test('assertEmailConfig reads Brevo API credentials and sender configuration', () => {
    const config = assertEmailConfig({
        BREVO_API_KEY: 'test-api-key',
        BREVO_SENDER_EMAIL: 'sender@example.com',
        BREVO_SENDER_NAME: 'Example Support',
    });

    assert.deepEqual(config, {
        apiKey: 'test-api-key',
        senderEmail: 'sender@example.com',
        senderName: 'Example Support',
    });
    assert.equal(
        getSenderAddress('DevDash Security', { BREVO_SENDER_EMAIL: 'sender@example.com' }),
        '"DevDash Security" <sender@example.com>'
    );
});

test('assertEmailConfig reports missing Brevo variables without SMTP requirements', () => {
    assert.throws(
        () => assertEmailConfig({}),
        /Missing: BREVO_API_KEY, BREVO_SENDER_EMAIL/
    );
});
