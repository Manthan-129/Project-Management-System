const bcrypt = require("bcrypt");
const { randomInt } = require("node:crypto");
const OTP = require("../models/OTP");
const sendBrevoEmail = require("./emailService");

const OTP_EXPIRY_MINUTES = Number.parseInt(process.env.OTP_EXPIRY_MINUTES, 10) > 0
    ? Number.parseInt(process.env.OTP_EXPIRY_MINUTES, 10)
    : 5;

const generateNumericOtp = () => randomInt(100000, 1000000).toString();

const sendOtpEmailDirect = async (mailOptions, sendEmail = sendBrevoEmail) => {
    try {
        await sendEmail(mailOptions);

    } catch (error) {
        console.error("Direct OTP email delivery failed.");

        const deliveryError = new Error(
            "Unable to send OTP email right now. Please try again later."
        );

        deliveryError.status = 502;

        throw deliveryError;
    }
};

const issueOtp = async ({
    email,
    purpose,
    buildMailOptions,
    sendEmail = sendOtpEmailDirect,
    expiryMinutes = OTP_EXPIRY_MINUTES,
    otpModel = OTP,
    hash = bcrypt.hash,
    now = Date.now,
}) => {
    const normalizedEmail = String(email || "").trim().toLowerCase();
    const normalizedPurpose = String(purpose || "").trim();
    const otpCode = generateNumericOtp();
    const otpHash = await hash(otpCode, 10);

    const expiresAt = new Date(now() + expiryMinutes * 60 * 1000);
    const filter = { email: normalizedEmail, purpose: normalizedPurpose };
    const update = { $set: { otp: otpHash, expiresAt } };
    let record;
    try {
        record = await otpModel.findOneAndUpdate(
            filter,
            update,
            { upsert: true, new: true, setDefaultsOnInsert: true }
        );
    } catch (error) {
        if (error.code !== 11000) throw error;
        record = await otpModel.findOneAndUpdate(
            filter,
            update,
            { new: true, setDefaultsOnInsert: true }
        );
    }

    try {
        const mailOptions = buildMailOptions(otpCode, expiryMinutes);
        await sendEmail(mailOptions);
    } catch (error) {
        await otpModel.deleteOne({ _id: record._id, otp: otpHash });
        throw error;
    }

    return { expiresInMinutes: expiryMinutes };
};

const verifyOtp = async ({
    email,
    purpose,
    otp,
    otpModel = OTP,
    compare = bcrypt.compare,
    now = () => new Date(),
}) => {
    const normalizedEmail = String(email || "").trim().toLowerCase();
    const normalizedPurpose = String(purpose || "").trim();
    const normalizedOtp = String(otp ?? "").trim();

    if (!/^\d{6}$/.test(normalizedOtp)) {
        return { valid: false, reason: "invalid" };
    }

    const otpRecord = await otpModel
        .findOne({ email: normalizedEmail, purpose: normalizedPurpose })
        .sort({ createdAt: -1 });

    if (!otpRecord) {
        return { valid: false, reason: "missing" };
    }

    const verifiedAt = now();
    if (otpRecord.expiresAt <= verifiedAt) {
        await otpModel.deleteOne({
            _id: otpRecord._id,
            otp: otpRecord.otp,
            expiresAt: { $lte: verifiedAt },
        });
        return { valid: false, reason: "expired" };
    }

    const isMatch = await compare(normalizedOtp, otpRecord.otp);
    if (!isMatch) {
        return { valid: false, reason: "invalid" };
    }

    const consumed = await otpModel.deleteOne({
        _id: otpRecord._id,
        otp: otpRecord.otp,
        expiresAt: { $gt: verifiedAt },
    });
    if (consumed.deletedCount !== 1) {
        return { valid: false, reason: "missing" };
    }
    return { valid: true };
};

module.exports = {
    issueOtp,
    verifyOtp,
    sendOtpEmailDirect,
    generateNumericOtp,
    OTP_EXPIRY_MINUTES,
};
