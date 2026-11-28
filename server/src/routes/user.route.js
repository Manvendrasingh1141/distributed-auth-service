import express from "express";
import authController from "../controllers/users/auth.controller.js";
import { authMiddleware } from "../middlewares/access.middleware.js";
import { refreshMiddleware } from "../middlewares/refresh.middleware.js";
import { logoutController, logoutAllController } from "../controllers/users/logout.controller.js";
import registerController from "../controllers/users/register.controller.js";
import { verifyEmailController } from "../controllers/users/verify-email.controller.js";
import resendOtpController from "../controllers/users/resend-otp.controller.js";
const authRouter = express.Router();

/**
 * POST /api/auth
 * @description Get all users
 * @access Public
 */

authRouter.post("/register", registerController.registerUser);
authRouter.post("/login", authController.loginUser);
authRouter.get("/get-all-users", authController.getAllUsers);
authRouter.post("/refresh-token", refreshMiddleware, authController.refreshTokenController);
authRouter.post("/logout", authMiddleware, logoutController);
authRouter.post("/logout-all", authMiddleware, logoutAllController);
authRouter.post("/verify-email", verifyEmailController);
authRouter.post("/resend-otp", resendOtpController);

export default authRouter;