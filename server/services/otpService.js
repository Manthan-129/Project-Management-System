const bcrypt = require("bcrypt");
const OTP = require("../models/OTP");
const { getTransporter } = require("../configs/nodemailer");
const { EmailConfigError } = require("../configs/emailConfig");

const OTP_EXPIRY_MINUTES = Number.parseInt(process.env.OTP_EXPIRY_MINUTES, 10) > 0
    ? Number.parseInt(process.env.OTP_EXPIRY_MINUTES, 10)
    : 5;

const generateNumericOtp = () => Math.floor(100000 + Math.random() * 900000).toString();

/**
 * Sends an OTP email directly through Nodemailer so OTP delivery
 * never passes through emailQueue or BullMQ.
 */
const sendOtpEmailDirect = async (mailOptions, getMailer = getTransporter) => {
    try {
        await getMailer().sendMail(mailOptions);
    } catch (error) {
        if (error instanceof EmailConfigError) {
            const configError = new Error(error.message);
            configError.status = 503;
            throw configError;
        }

        const deliveryError = new Error("Unable to send OTP email right now. Please try again later.");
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
    const otpCode = generateNumericOtp();
    const otpHash = await hash(otpCode, 10);

    await otpModel.deleteMany({ email, purpose });

    await otpModel.create({
        email,
        purpose,
        otp: otpHash,
        expiresAt: new Date(now() + expiryMinutes * 60 * 1000),
    });

    try {
        const mailOptions = buildMailOptions(otpCode, expiryMinutes);
        await sendEmail(mailOptions);
    } catch (error) {
        await otpModel.deleteMany({ email, purpose });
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
    const otpRecord = await otpModel.findOne({ email, purpose }).sort({ createdAt: -1 });

    if (!otpRecord) {
        return { valid: false, reason: "missing" };
    }

    if (otpRecord.expiresAt < now()) {
        await otpModel.deleteOne({ _id: otpRecord._id });
        return { valid: false, reason: "expired" };
    }

    const isMatch = await compare(otp, otpRecord.otp);
    if (!isMatch) {
        return { valid: false, reason: "invalid" };
    }

    await otpModel.deleteOne({ _id: otpRecord._id });
    return { valid: true };
};

module.exports = {
    issueOtp,
    verifyOtp,
    sendOtpEmailDirect,
    OTP_EXPIRY_MINUTES,
};
