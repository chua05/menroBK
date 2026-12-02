const authService = require("../services/auth.service");

const {
  sendSuccess,
  sendError
} = require("../utils/response.util");


// VERIFY USER
const verifyUser = async (req, res) => {

  try {
    const profile = await authService.createUserProfile(
      req.firebaseUser,
      { existingProfile: req.existingUserProfile }
    );

    return sendSuccess(
      res,
      200,
      "Authenticated",
      profile
    );

  }

  catch (error) {

    console.error(error);

    return sendError(
      res,
      500,
      "Authentication failed"
    );

  }

};


// GET PROFILE
const getProfile = async (req, res) => {

  try {

    const profile = await authService.getUserProfile(

      req.user.uid

    );


    return sendSuccess(

      res,

      200,

      "Profile retrieved",

      profile

    );

  }

  catch (error) {

  console.error(error);

  return sendError(

    res,

    500,

    error.message

  );

}};


// UPDATE PROFILE
const updateProfile = async (req, res) => {

  try {

    const profile = await authService.updateUserProfile(

      req.user.uid,

      req.body

    );


    return sendSuccess(

      res,

      200,

      "Profile updated",

      profile

    );

  }

  catch (error) {

    console.error(error);

    return sendError(res, 400, error.message);

  }

};


// REGISTER
const register = async (req, res) => {

  try {

    const {

      fullName,
      username,
      email,
      contactNumber,
      password,
      userType,
      userTypeDetail,
      barangay,
      province,
      municipality

    } = req.body || {};



    if (

      typeof fullName !== "string" || !fullName.trim() ||

      typeof username !== "string" || !username.trim() ||

      typeof email !== "string" || !email.trim() ||

      typeof contactNumber !== "string" || !contactNumber.trim() ||

      typeof password !== "string" || !password ||

      typeof userType !== "string" || !userType.trim()

    ) {

      return sendError(
        res,
        400,
        "Required fields missing"
      );

    }

    const normalizedEmail = email.trim().toLowerCase();
    const normalizedContactNumber = contactNumber.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return sendError(res, 400, "Invalid email address");
    }

    if (

      !/^09\d{9}$/.test(normalizedContactNumber)
      ){

      return sendError(
      res,
      400,
      "Invalid contact number"
      );
      }



    const user = await authService.registerUser({
      fullName: fullName.trim(),
      username: username.trim(),
      email: normalizedEmail,
      contactNumber: normalizedContactNumber,
      password,
      userType,
      userTypeDetail,
      barangay,
      province,
      municipality
    });
    return sendSuccess(

      res,

      201,

      "Registration successful",

      user

    );

  }

  catch (error) {
    if (error.code === "auth/email-already-exists") {
      return sendError(res, 409, "Email is already registered.");
    }
    if (error.code === "auth/invalid-email" || error.code === "auth/invalid-password") {
      return sendError(res, 400, "Invalid registration details.");
    }
    if (/^Please (select|enter|specify)/.test(error.message || "")) {
      return sendError(res, 400, error.message);
    }
    console.error("Registration failed:", error);
    return sendError(res, 500, "Registration failed. Please try again.");

  }

};

const VERIFICATION_EMAIL_FAILED = "We couldn't send your verification email. Please try again later or contact MENRO support.";

const resendVerification = async (req, res) => {
  try {
    const result = await authService.resendVerificationEmail(req.user.uid);
    if (result.alreadyVerified) {
      return sendSuccess(res, 200, "Email address is already verified.", result);
    }
    // The code lets the frontend fall back to Firebase's own verification sender;
    // the message stays free of configuration details for ordinary users.
    if (!result.sent) {
      return sendError(res, 503, VERIFICATION_EMAIL_FAILED, { code: result.reason || "EMAIL_PROVIDER_NOT_CONFIGURED" });
    }
    return sendSuccess(res, 200, "Verification email sent.", { sent: true });
  } catch (error) {
    console.error("Verification email resend failed:", error.code || error.message);
    return sendError(res, 502, VERIFICATION_EMAIL_FAILED, { code: "EMAIL_DELIVERY_FAILED" });
  }
};


module.exports = {

  register,

  verifyUser,

  getProfile,

  updateProfile,
  resendVerification,

};
