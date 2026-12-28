const express= require('express')

const settingsRouter= express.Router();

const { updateUserInfo, getUserProfile }= require('../controllers/SettingsControllers/ProfilePageControllers');

const { updateUserEmailOTPRequest, verifyUpdateUserEmailOTP, deactivateUserAccount, deleteUserAccount }= require('../controllers/SettingsControllers/AccountPageControllers');

const { getPrivacySettings, updatePrivacySettings }= require('../controllers/SettingsControllers/PrivacyPageControllers');

const { getAppearanceSettings, updateAppearanceSettings }= require('../controllers/SettingsControllers/AppearanceControllers');

const {
	changePasswordOfUser,
	getTwoFactorStatus,
	setupTwoFactorAuthentication,
	verifyAndEnableTwoFactorAuthentication,
	disableTwoFactorAuthentication,
	verifyAndDisableTwoFactorAuthentication,
}= require('../controllers/SettingsControllers/SecurityPageControllers');

const {
	getIntegrationStatus,
	initiateIntegrationConnection,
	handleIntegrationCallback,
	disconnectIntegration,
	toggleIntegrationAutoSync,
}= require('../controllers/SettingsControllers/IntegrationPageControllers');

const { getNotificationSettings, updateNotificationSettings }= require('../controllers/SettingsControllers/NotificationPageControllers');

const {authMiddleware}= require('../middlewares/authMiddlewares');

const { uploader }= require('../middlewares/multer');
const { otpRequestLimiter, otpVerificationLimiter } = require('../middlewares/otpRateLimiters');

// ProfilePage.jsx file
settingsRouter.put('/update-profile', authMiddleware, uploader.single('profilePicture'), updateUserInfo);
settingsRouter.patch('/update-profile', authMiddleware, uploader.single('profilePicture'), updateUserInfo);
settingsRouter.patch('/update-user-info', authMiddleware, uploader.single('profilePicture'), updateUserInfo);
settingsRouter.put('/update-user-info', authMiddleware, uploader.single('profilePicture'), updateUserInfo);
settingsRouter.get('/profile/:username', authMiddleware, getUserProfile);

// AccountPage.jsx file
settingsRouter.post('/update-email/request-otp', authMiddleware, otpRequestLimiter, updateUserEmailOTPRequest);
settingsRouter.post('/update-email-otp-request', authMiddleware, otpRequestLimiter, updateUserEmailOTPRequest);
settingsRouter.post('/update-email/verify-otp', authMiddleware, otpVerificationLimiter, verifyUpdateUserEmailOTP);
settingsRouter.post('/verify-update-email-otp', authMiddleware, otpVerificationLimiter, verifyUpdateUserEmailOTP);
settingsRouter.post('/deactivate-account', authMiddleware, deactivateUserAccount);
settingsRouter.delete('/delete-account', authMiddleware, deleteUserAccount);

// PrivacyPage.jsx file
settingsRouter.get('/get-privacy-settings', authMiddleware, getPrivacySettings);
settingsRouter.put('/update-privacy-settings', authMiddleware, updatePrivacySettings);

// AppearancePage.jsx file
settingsRouter.get('/get-appearance-settings', authMiddleware, getAppearanceSettings);
settingsRouter.put('/update-appearance-settings', authMiddleware, updateAppearanceSettings);

// SecurityPage.jsx file
settingsRouter.patch('/change-password', authMiddleware, changePasswordOfUser);
settingsRouter.get('/2fa-status', authMiddleware, getTwoFactorStatus);
settingsRouter.post('/2fa-setup', authMiddleware, otpRequestLimiter, setupTwoFactorAuthentication);
settingsRouter.post('/2fa/setup', authMiddleware, otpRequestLimiter, setupTwoFactorAuthentication);
settingsRouter.post('/2fa-verify-enable', authMiddleware, otpVerificationLimiter, verifyAndEnableTwoFactorAuthentication);
settingsRouter.post('/2fa/enable', authMiddleware, otpVerificationLimiter, verifyAndEnableTwoFactorAuthentication);
settingsRouter.post('/2fa-disable', authMiddleware, otpRequestLimiter, disableTwoFactorAuthentication);
settingsRouter.post('/2fa/disable-request', authMiddleware, otpRequestLimiter, disableTwoFactorAuthentication);
settingsRouter.post('/2fa-verify-disable', authMiddleware, otpVerificationLimiter, verifyAndDisableTwoFactorAuthentication);
settingsRouter.post('/2fa/disable', authMiddleware, otpVerificationLimiter, verifyAndDisableTwoFactorAuthentication);

// IntegrationPage.jsx file
settingsRouter.get('/integrations/status', authMiddleware, getIntegrationStatus);
settingsRouter.get('/integrations/:platform/connect', authMiddleware, initiateIntegrationConnection);
settingsRouter.get('/integrations/:platform/callback', handleIntegrationCallback);
settingsRouter.post('/integrations/:platform/disconnect', authMiddleware, disconnectIntegration);
settingsRouter.post('/integrations/:platform/toggle-sync', authMiddleware, toggleIntegrationAutoSync);
settingsRouter.post('/integrations/:platform/auto-sync', authMiddleware, toggleIntegrationAutoSync);

// NotificationPage.jsx file
settingsRouter.get('/get-notification-settings', authMiddleware, getNotificationSettings);
settingsRouter.put('/update-notification-settings', authMiddleware, updateNotificationSettings);

module.exports= settingsRouter;