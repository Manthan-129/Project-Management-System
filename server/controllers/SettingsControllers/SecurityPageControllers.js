require('dotenv').config();

const User = require("../../models/User");
const bcrypt = require("bcrypt");
const { issueOtp, verifyOtp } = require("../../services/otpService");
const { getSenderAddress } = require("../../configs/emailConfig");
const { twoFactorTemplateEnable, twoFactorTemplateDisable } = require("../../utils/emailTemplates");

const TWO_FACTOR_ENABLE_PURPOSE = process.env.TWO_FACTOR_ENABLE_PURPOSE?.trim() || 'two-factor-enable';
const TWO_FACTOR_DISABLE_PURPOSE = process.env.TWO_FACTOR_DISABLE_PURPOSE?.trim() || 'two-factor-disable';
const TWO_FACTOR_OTP_EXPIRY_MINUTES = Number.parseInt(process.env.TWO_FACTOR_OTP_EXPIRY_MINUTES, 10) > 0
    ? Number.parseInt(process.env.TWO_FACTOR_OTP_EXPIRY_MINUTES, 10)
    : Number.parseInt(process.env.OTP_EXPIRY_MINUTES, 10) > 0
        ? Number.parseInt(process.env.OTP_EXPIRY_MINUTES, 10)
        : 5;

const changePasswordOfUser = async (req, res) => {
    try {
        const userId = req.userId;
        const { currentPassword, newPassword } = req.body;

        if (!currentPassword || !newPassword) {
            return res.status(400).json({ success: false, message: "Current and new password are required" });
        }

        if (newPassword.length < 8) {
            return res.status(400).json({ success: false, message: "New password must be at least 8 characters" });
        }

        if (currentPassword === newPassword) {
            return res.status(400).json({ success: false, message: "New password must be different from current password" });
        }

        const user = await User.findById(userId).select("+password");

        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        const isMatch = await bcrypt.compare(currentPassword, user.password);

        if (!isMatch) {
            return res.status(401).json({ success: false, message: "Current password is incorrect" });
        }

        const hashNewPassword = await bcrypt.hash(newPassword, 10);
        user.password = hashNewPassword;

        await user.save();

        return res.status(200).json({ success: true, message: "Password changed successfully" });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Error in Change Password Function" });
    }
};

const getTwoFactorStatus = async (req, res) => {
    try {
        const userId = req.userId;
        const user = await User.findById(userId).select("twoFactorEnabled");

        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        return res.status(200).json({ success: true, twoFactorEnabled: user.twoFactorEnabled });

    } catch (error) {
        return res.status(500).json({ success: false, message: "Error in Get Two Factor Status Function" });
    }
};

const setupTwoFactorAuthentication = async (req, res) => {
    try {
        const userId = req.userId;
        const user = await User.findById(userId).select('email twoFactorEnabled').lean();
        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        if (user.twoFactorEnabled) {
            return res.status(400).json({ success: false, message: "Two-factor authentication is already enabled" });
        }

        await issueOtp({
            email: user.email,
            purpose: TWO_FACTOR_ENABLE_PURPOSE,
            expiryMinutes: TWO_FACTOR_OTP_EXPIRY_MINUTES,
            buildMailOptions: (otp, expiresInMinutes) => {
                const template = twoFactorTemplateEnable(otp, expiresInMinutes);
                return {
                    from: getSenderAddress("DevDash Security"),
                    to: user.email,
                    subject: template.subject,
                    text: template.html.replace(/<[^>]+>/g, ''),
                    html: template.html,
                };
            },
        });

        return res.status(200).json({ success: true, message: "OTP sent to email for 2FA setup" });

    } catch (error) {
        if (error.status) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        return res.status(500).json({ success: false, message: "Error in Setup Two Factor Authentication Function" });
    }
};

const verifyAndEnableTwoFactorAuthentication = async (req, res) => {
    try {
        const userId = req.userId;
        const { otp } = req.body;

        if (!otp) {
            return res.status(400).json({ success: false, message: "OTP is required" });
        }
        const user = await User.findById(userId);

        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        if (user.twoFactorEnabled) {
            return res.status(400).json({ success: false, message: "Two-factor authentication is already enabled" });
        }

        const otpVerification = await verifyOtp({
            email: user.email,
            purpose: TWO_FACTOR_ENABLE_PURPOSE,
            otp,
        });

        if (!otpVerification.valid) {
            if (otpVerification.reason === "expired") {
                return res.status(400).json({ success: false, message: "OTP has expired. Please request a new one." });
            }
            if (otpVerification.reason === "invalid") {
                return res.status(400).json({ success: false, message: "Invalid OTP" });
            }
            return res.status(400).json({ success: false, message: "No OTP request found for enabling 2FA" });
        }

        user.twoFactorEnabled = true;
        await user.save();

        return res.status(200).json({ success: true, message: "Two-factor authentication enabled successfully" });

    } catch (error) {
        return res.status(500).json({ success: false, message: "Error in Verify and Enable Two Factor Authentication Function" });
    }
};

const disableTwoFactorAuthentication = async (req, res) => {
    try {
        const userId = req.userId;

        const user = await User.findById(userId);

        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        if (!user.twoFactorEnabled) {
            return res.status(400).json({ success: false, message: "Two-factor authentication is not enabled" });
        }

        await issueOtp({
            email: user.email,
            purpose: TWO_FACTOR_DISABLE_PURPOSE,
            expiryMinutes: TWO_FACTOR_OTP_EXPIRY_MINUTES,
            buildMailOptions: (otp, expiresInMinutes) => {
                const template = twoFactorTemplateDisable(otp, expiresInMinutes);
                return {
                    from: getSenderAddress("DevDash Security"),
                    to: user.email,
                    subject: template.subject,
                    text: template.html.replace(/<[^>]+>/g, ''),
                    html: template.html,
                };
            },
        });

        return res.status(200).json({ success: true, message: "OTP sent to email for 2FA disable" });

    } catch (error) {
        if (error.status) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        return res.status(500).json({ success: false, message: "Error in Disable Two Factor Authentication Function" });
    }
};

const verifyAndDisableTwoFactorAuthentication = async (req, res) => {
    try {
        const userId = req.userId;
        const { otp } = req.body;

        if (!otp) {
            return res.status(400).json({ success: false, message: "OTP is required" });
        }

        const user = await User.findById(userId);

        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        if (!user.twoFactorEnabled) {
            return res.status(400).json({ success: false, message: "Two-factor authentication is not enabled" });
        }

        const otpVerification = await verifyOtp({
            email: user.email,
            purpose: TWO_FACTOR_DISABLE_PURPOSE,
            otp,
        });

        if (!otpVerification.valid) {
            if (otpVerification.reason === "expired") {
                return res.status(400).json({ success: false, message: "OTP has expired. Please request a new one." });
            }
            if (otpVerification.reason === "invalid") {
                return res.status(400).json({ success: false, message: "Invalid OTP" });
            }
            return res.status(400).json({ success: false, message: "No OTP request found for disabling 2FA" });
        }

        user.twoFactorEnabled = false;
        await user.save();

        return res.status(200).json({ success: true, message: "Two-factor authentication disabled successfully" });

    } catch (error) {
        return res.status(500).json({ success: false, message: "Error in Verify and Disable Two Factor Authentication Function" });
    }
};

module.exports = {
    changePasswordOfUser,
    getTwoFactorStatus,
    setupTwoFactorAuthentication,
    verifyAndEnableTwoFactorAuthentication,
    disableTwoFactorAuthentication,
    verifyAndDisableTwoFactorAuthentication,
};
