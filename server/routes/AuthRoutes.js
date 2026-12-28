const express= require('express');

const authRouter= express.Router();

const {
	loginUser,
	verifyLoginTwoFactor,
	sendRegistrationOTP,
	verifyRegistrationOTP,
	userInfo,
	forgetPasswordOTPRequest,
	verifyForgetPasswordOTPAndUpdate,
}= require('../controllers/AuthControllers');

const {authMiddleware}= require('../middlewares/authMiddlewares')
const { otpRequestLimiter, otpVerificationLimiter, loginRateLimiter } = require('../middlewares/otpRateLimiters')

authRouter.post('/login', loginRateLimiter, loginUser);
authRouter.post('/verify-login-2fa', otpVerificationLimiter, verifyLoginTwoFactor);
authRouter.post('/verify-2fa', otpVerificationLimiter, verifyLoginTwoFactor);
authRouter.post('/send-registration-otp', otpRequestLimiter, sendRegistrationOTP);
authRouter.post('/send-otp', otpRequestLimiter, sendRegistrationOTP);
authRouter.post('/verify-registration-otp', otpVerificationLimiter, verifyRegistrationOTP);
authRouter.get('/user-info', authMiddleware, userInfo);
authRouter.post('/forget-password-otp-request', otpRequestLimiter, forgetPasswordOTPRequest);
authRouter.post('/forget-password/send-otp', otpRequestLimiter, forgetPasswordOTPRequest);
authRouter.post('/verify-change-pass-otp', otpVerificationLimiter, verifyForgetPasswordOTPAndUpdate);
authRouter.post('/forget-password/verify-otp', otpVerificationLimiter, verifyForgetPasswordOTPAndUpdate);

module.exports= {authRouter}; 
