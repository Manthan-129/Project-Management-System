const test = require('node:test');
const assert = require('node:assert/strict');

const {
    issueOtp,
    verifyOtp,
    sendOtpEmailDirect,
    generateNumericOtp,
} = require('../services/otpService');

const createOtpModel = () => {
    const state = { record: null, deleted: [] };

    return {
        state,
        findOneAndUpdate: async (filter, update) => {
            state.record = {
                _id: 'active-otp',
                email: filter.email,
                purpose: filter.purpose,
                otp: update.$set.otp,
                expiresAt: update.$set.expiresAt,
            };
            return state.record;
        },
        findOne: () => ({ sort: async () => state.record }),
        deleteOne: async (query) => {
            state.deleted.push(query);
            const matches = state.record
                && state.record._id === query._id
                && (!query.otp || state.record.otp === query.otp)
                && (!query.expiresAt
                    || (query.expiresAt.$gt && state.record.expiresAt > query.expiresAt.$gt)
                    || (query.expiresAt.$lte && state.record.expiresAt <= query.expiresAt.$lte));
            if (matches) {
                state.record = null;
                return { deletedCount: 1 };
            }
            return { deletedCount: 0 };
        },
    };
};

test('generateNumericOtp creates a six-digit numeric code', () => {
    assert.match(generateNumericOtp(), /^\d{6}$/);
});

test('issueOtp stores only a hash and sends the generated code', async () => {
    const otpModel = createOtpModel();
    const sentEmails = [];

    await issueOtp({
        email: ' USER@example.com ',
        purpose: 'registration',
        otpModel,
        now: () => 1000,
        hash: async (raw) => `hash:${raw}`,
        buildMailOptions: (otp) => ({ to: 'user@example.com', subject: `OTP ${otp}` }),
        sendEmail: async (mailOptions) => sentEmails.push(mailOptions),
    });

    assert.equal(otpModel.state.record.email, 'user@example.com');
    assert.equal(otpModel.state.record.purpose, 'registration');
    assert.match(otpModel.state.record.otp, /^hash:\d{6}$/);
    assert.match(sentEmails[0].subject, /^OTP \d{6}$/);
    assert.equal(otpModel.state.record.expiresAt.getTime(), 301000);
});

test('issueOtp removes its stored code when delivery fails', async () => {
    const otpModel = createOtpModel();

    await assert.rejects(
        issueOtp({
            email: 'user@example.com',
            purpose: 'registration',
            otpModel,
            hash: async (raw) => `hash:${raw}`,
            buildMailOptions: () => ({ to: 'user@example.com', subject: 'OTP' }),
            sendEmail: async () => {
                throw new Error('provider failure');
            },
        }),
        /provider failure/
    );

    assert.equal(otpModel.state.record, null);
});

test('verifyOtp rejects missing, malformed, expired, and incorrect codes', async () => {
    const otpModel = createOtpModel();
    const missing = await verifyOtp({
        email: 'user@example.com',
        purpose: 'registration',
        otp: '123456',
        otpModel,
    });
    assert.deepEqual(missing, { valid: false, reason: 'missing' });

    otpModel.state.record = {
        _id: 'expired',
        otp: 'hash',
        expiresAt: new Date('2020-01-01T00:00:00Z'),
    };
    const expired = await verifyOtp({
        email: 'user@example.com',
        purpose: 'registration',
        otp: '123456',
        otpModel,
        now: () => new Date('2020-01-01T00:00:01Z'),
    });
    assert.deepEqual(expired, { valid: false, reason: 'expired' });
    assert.equal(otpModel.state.record, null);

    otpModel.state.record = {
        _id: 'active',
        otp: 'hash',
        expiresAt: new Date('2099-01-01T00:00:00Z'),
    };
    const malformed = await verifyOtp({
        email: 'user@example.com',
        purpose: 'registration',
        otp: '12x',
        otpModel,
    });
    assert.deepEqual(malformed, { valid: false, reason: 'invalid' });

    const incorrect = await verifyOtp({
        email: 'user@example.com',
        purpose: 'registration',
        otp: '123456',
        otpModel,
        compare: async () => false,
    });
    assert.deepEqual(incorrect, { valid: false, reason: 'invalid' });
    assert.equal(otpModel.state.record._id, 'active');
});

test('verifyOtp consumes a correct code once, including concurrent submissions', async () => {
    const otpModel = createOtpModel();
    otpModel.state.record = {
        _id: 'active',
        otp: 'hash',
        expiresAt: new Date('2099-01-01T00:00:00Z'),
    };

    const verify = () => verifyOtp({
        email: 'user@example.com',
        purpose: 'registration',
        otp: '123456',
        otpModel,
        compare: async () => {
            await new Promise((resolve) => setImmediate(resolve));
            return true;
        },
    });
    const results = await Promise.all([verify(), verify()]);

    assert.equal(results.filter((result) => result.valid).length, 1);
    assert.equal(otpModel.state.record, null);
    assert.deepEqual(await verify(), { valid: false, reason: 'missing' });
});

test('sendOtpEmailDirect maps provider errors to a safe delivery error', async () => {
    await assert.rejects(
        sendOtpEmailDirect({ to: 'user@example.com' }, async () => {
            throw new Error('private provider details');
        }),
        (error) => error.status === 502 && /Unable to send OTP email/.test(error.message)
    );
});
