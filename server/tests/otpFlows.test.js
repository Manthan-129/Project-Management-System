const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET_KEY = 'test-jwt-secret';
process.env.BREVO_SENDER_EMAIL = 'sender@example.com';

const otpServicePath = require.resolve('../services/otpService');
const issueCalls = [];
const verificationCalls = [];
require.cache[otpServicePath] = {
    id: otpServicePath,
    filename: otpServicePath,
    loaded: true,
    exports: {
        issueOtp: async (options) => {
            issueCalls.push({
                email: options.email,
                purpose: options.purpose,
                mailOptions: options.buildMailOptions('123456', options.expiryMinutes || 5),
            });
        },
        verifyOtp: async (options) => {
            verificationCalls.push({ email: options.email, purpose: options.purpose, otp: options.otp });
            return { valid: true };
        },
    },
};

const User = require('../models/User');
const bcrypt = require('bcrypt');
const Auth = require('../controllers/AuthControllers');
const Security = require('../controllers/SettingsControllers/SecurityPageControllers');
const Account = require('../controllers/SettingsControllers/AccountPageControllers');
const mongoose = require('mongoose');

const query = (value) => ({
    select() { return this; },
    lean: async () => value,
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
});

const response = () => ({
    statusCode: 200,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    },
});

test('all auth and settings OTP flows use the shared issue/verify service', async (t) => {
    const original = {
        findOne: User.findOne,
        findById: User.findById,
        create: User.create,
        compare: bcrypt.compare,
        hash: bcrypt.hash,
        startSession: mongoose.startSession,
    };
    const accountUser = {
        _id: 'user-id',
        email: 'old@example.com',
        username: 'sample',
        password: 'password-hash',
        firstName: 'Test',
        lastName: 'User',
        twoFactorEnabled: false,
        isActive: true,
        save: async function () {},
    };
    let findOneUser = null;
    let findByIdUser = accountUser;

    t.after(() => {
        User.findOne = original.findOne;
        User.findById = original.findById;
        User.create = original.create;
        bcrypt.compare = original.compare;
        bcrypt.hash = original.hash;
        mongoose.startSession = original.startSession;
        delete require.cache[otpServicePath];
    });

    User.findOne = () => query(findOneUser);
    User.findById = () => query(findByIdUser);
    User.create = async (attributes) => ({ ...attributes, _id: 'registered-user' });
    bcrypt.compare = async () => true;
    bcrypt.hash = async () => 'new-password-hash';
    mongoose.startSession = async () => ({
        withTransaction: async (callback) => callback(),
        endSession: async () => {},
    });

    const registerResponse = response();
    findOneUser = null;
    await Auth.sendRegistrationOTP({
        body: { email: 'new@example.com', username: 'new-user' },
    }, registerResponse);
    assert.equal(registerResponse.body.success, true);
    assert.equal(issueCalls.at(-1).purpose, 'registration');

    const registrationVerifyResponse = response();
    await Auth.verifyRegistrationOTP({
        body: {
            email: 'new@example.com',
            username: 'new-user',
            password: 'password',
            otp: '123456',
            firstName: 'New',
            lastName: 'User',
        },
    }, registrationVerifyResponse);
    assert.equal(registrationVerifyResponse.body.success, true);
    assert.equal(verificationCalls.at(-1).purpose, 'registration');

    const twoFactorUser = { ...accountUser, twoFactorEnabled: true };
    findOneUser = twoFactorUser;
    const loginResponse = response();
    await Auth.loginUser({
        body: { email: twoFactorUser.email, password: 'password' },
    }, loginResponse);
    assert.equal(loginResponse.body.twoFactorRequired, true);
    assert.equal(issueCalls.at(-1).purpose, 'login_2fa');

    const loginVerifyResponse = response();
    await Auth.verifyLoginTwoFactor({
        body: { otp: '123456', twoFactorToken: loginResponse.body.twoFactorToken },
    }, loginVerifyResponse);
    assert.equal(loginVerifyResponse.body.success, true);
    assert.equal(verificationCalls.at(-1).purpose, 'login_2fa');

    findOneUser = accountUser;
    const resetRequestResponse = response();
    await Auth.forgetPasswordOTPRequest({
        body: { email: accountUser.email },
    }, resetRequestResponse);
    assert.equal(resetRequestResponse.body.success, true);
    assert.equal(issueCalls.at(-1).purpose, 'forget_password');

    const resetResponse = response();
    await Auth.verifyForgetPasswordOTPAndUpdate({
        body: { email: accountUser.email, otp: '123456', newPass: 'new-password' },
    }, resetResponse);
    assert.equal(resetResponse.body.success, true);
    assert.equal(verificationCalls.at(-1).purpose, 'forget_password');

    findByIdUser = accountUser;
    const enableRequestResponse = response();
    await Security.setupTwoFactorAuthentication({ userId: 'user-id' }, enableRequestResponse);
    assert.equal(enableRequestResponse.body.success, true);
    assert.equal(issueCalls.at(-1).purpose, 'two-factor-enable');

    const enableResponse = response();
    await Security.verifyAndEnableTwoFactorAuthentication({
        userId: 'user-id',
        body: { otp: '123456' },
    }, enableResponse);
    assert.equal(enableResponse.body.success, true);
    assert.equal(verificationCalls.at(-1).purpose, 'two-factor-enable');

    accountUser.twoFactorEnabled = true;
    const disableRequestResponse = response();
    await Security.disableTwoFactorAuthentication({ userId: 'user-id' }, disableRequestResponse);
    assert.equal(disableRequestResponse.body.success, true);
    assert.equal(issueCalls.at(-1).purpose, 'two-factor-disable');

    const disableResponse = response();
    await Security.verifyAndDisableTwoFactorAuthentication({
        userId: 'user-id',
        body: { otp: '123456' },
    }, disableResponse);
    assert.equal(disableResponse.body.success, true);
    assert.equal(verificationCalls.at(-1).purpose, 'two-factor-disable');

    accountUser.twoFactorEnabled = false;
    findOneUser = null;
    const emailRequestResponse = response();
    await Account.updateUserEmailOTPRequest({
        userId: 'user-id',
        body: { newEmail: 'updated@example.com' },
    }, emailRequestResponse);
    assert.equal(emailRequestResponse.body.success, true);
    assert.equal(issueCalls.at(-1).purpose, 'update-email');

    const emailVerifyResponse = response();
    await Account.verifyUpdateUserEmailOTP({
        userId: 'user-id',
        body: { newEmail: 'updated@example.com', password: 'password', otp: '123456' },
    }, emailVerifyResponse);
    assert.equal(emailVerifyResponse.body.success, true);
    assert.equal(verificationCalls.at(-1).purpose, 'update-email');
    assert.equal(accountUser.email, 'updated@example.com');
});
