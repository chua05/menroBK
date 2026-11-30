const { auth, db } = require("../config/firebase");
const { validateParticipantProfile, isParticipantProfileComplete } = require("../utils/userProfile.util");
const { nextRecordNumber } = require("../utils/recordNumber.util");
const { sendRegistrationEmails, sendVerificationEmail } = require("./email.service");

const { MUNICIPALITY, PROVINCE } = require("../config/municipality");

const users = db.collection("users");
const clean = (value) => typeof value === "string" ? value.trim() : "";
const BARANGAY_SECTORS = ["Barangay Official", "Volunteer"];
const withCompleteness = (profile) => ({
  ...profile,
  profileComplete: isParticipantProfileComplete(profile),
});

async function createUserProfile(user, options = {}) {
  const ref = users.doc(user.uid);
  const hasPrefetchedProfile = Object.hasOwn(options, "existingProfile");
  const prefetchedProfile = hasPrefetchedProfile ? options.existingProfile : undefined;
  const doc = hasPrefetchedProfile ? null : await ref.get();
  const existingProfile = hasPrefetchedProfile
    ? prefetchedProfile
    : doc.exists ? { ...doc.data(), uid: doc.id } : null;
  const now = new Date();
  // firstLogin (reported, never stored): this request created the profile, or a registered account has not signed in
  // yet (lastLoginAt is null). A profile without a recorded lastLoginAt counts as returning.
  if (!existingProfile) {
    let created = false;
    await db.runTransaction(async (transaction) => {
      const current = await transaction.get(ref);
      if (current.exists) return;
      created = true;
      const userNumber = await nextRecordNumber(transaction, {
        prefix: "USR",
        counterKey: "users",
        date: now,
        timestamp: now,
      });
      transaction.create(ref, {
        uid: user.uid,
        userNumber,
        fullName: user.name || user.displayName || user.fullName || "",
        email: user.email || "",
        username: user.username || "",
        role: "participant",
        userType: "",
        userTypeDetail: "",
        affiliationName: "",
        organization: "",
        contactNumber: "",
        barangay: "",
        profileComplete: false,
        status: "active",
        photoURL: user.picture || user.photoURL || "",
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
      });
    });
    return { ...withCompleteness((await ref.get()).data()), firstLogin: created };
  } else {
    const firstLogin = Object.hasOwn(existingProfile, "lastLoginAt") && existingProfile.lastLoginAt === null;
    await ref.update({ lastLoginAt: now, updatedAt: now });
    return {
      ...withCompleteness({
        ...existingProfile,
        lastLoginAt: now,
        updatedAt: now,
      }),
      firstLogin,
    };
  }
}

async function getUserProfile(uid) {
  const doc = await users.doc(uid).get();
  if (!doc.exists) throw new Error("User not found");
  return withCompleteness(doc.data());
}

async function updateUserProfile(uid, data = {}) {
  const ref = users.doc(uid);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("User not found");
  const current = doc.data();
  const updates = {};
  for (const field of ["fullName", "username", "photoURL"]) {
    if (data[field] !== undefined) updates[field] = clean(data[field]);
  }
  if (data.contactNumber !== undefined) {
    const contactNumber = clean(data.contactNumber);
    if (!/^09\d{9}$/.test(contactNumber)) throw new Error("Invalid contact number");
    updates.contactNumber = contactNumber;
  }
  if (data.userType !== undefined || data.userTypeDetail !== undefined || data.barangay !== undefined) {
    const nextUserType = data.userType ?? current.userType;
    // Only check the Bulan dataset when the barangay actually changes or a sector
    // change newly requires one, so legacy accounts can still save other fields.
    const barangayChanged = data.barangay !== undefined && clean(data.barangay) !== clean(current.barangay);
    const newlyRequiresBarangay = BARANGAY_SECTORS.includes(clean(nextUserType))
      && !BARANGAY_SECTORS.includes(clean(current.userType));
    Object.assign(updates, validateParticipantProfile({
      userType: nextUserType,
      userTypeDetail: data.userTypeDetail ?? current.userTypeDetail,
      barangay: data.barangay ?? current.barangay,
    }, { verifyBarangay: barangayChanged || newlyRequiresBarangay }));
  }
  updates.profileComplete = isParticipantProfileComplete({ ...current, ...updates });
  updates.updatedAt = new Date();
  await ref.update(updates);
  return withCompleteness((await ref.get()).data());
}

function resolveRegistrationLocation({ province, municipality } = {}) {
  const matches = (value, canonical) => {
    if (value === undefined || value === null) return true;
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    return !trimmed || trimmed.toLowerCase() === canonical.toLowerCase();
  };
  if (!matches(province, PROVINCE) || !matches(municipality, MUNICIPALITY)) {
    throw new Error(`Please select ${MUNICIPALITY}, ${PROVINCE} as your registration location.`);
  }
  return { province: PROVINCE, municipality: MUNICIPALITY };
}

async function registerUser({ fullName, username, email, contactNumber, password, userType, userTypeDetail, barangay, province, municipality }) {
  const participantProfile = validateParticipantProfile({ userType, userTypeDetail, barangay }, { verifyBarangay: true });
  const registrationLocation = resolveRegistrationLocation({ province, municipality });
  const firebaseUser = await auth.createUser({ email, password, displayName: fullName });
  const now = new Date();
  const profile = {
    uid: firebaseUser.uid,
    fullName,
    username,
    email,
    role: "participant",
    ...participantProfile,
    ...registrationLocation,
    contactNumber: contactNumber || "",
    profileComplete: true,
    status: "active",
    photoURL: "",
    createdAt: now,
    updatedAt: now,
    lastLoginAt: null,
  };
  try {
    const ref = users.doc(firebaseUser.uid);
    await db.runTransaction(async (transaction) => {
      const userNumber = await nextRecordNumber(transaction, {
        prefix: "USR",
        counterKey: "users",
        date: now,
        timestamp: now,
      });
      transaction.create(ref, { ...profile, userNumber });
      profile.userNumber = userNumber;
    });
  } catch (error) {
    try { await auth.deleteUser(firebaseUser.uid); } catch (cleanupError) {
      console.error("Failed to remove incomplete Firebase Auth account:", cleanupError);
    }
    throw new Error("User profile could not be created.");
  }
  const emailDelivery = await sendRegistrationEmails({ email, displayName: fullName });
  return { ...profile, emailDelivery };
}

async function resendVerificationEmail(uid) {
  const [firebaseUser, profile] = await Promise.all([
    auth.getUser(uid),
    getUserProfile(uid),
  ]);
  if (firebaseUser.emailVerified) {
    return { sent: false, alreadyVerified: true };
  }
  const email = firebaseUser.email || profile.email;
  if (!email) throw new Error("Account email is unavailable.");
  return sendVerificationEmail({
    email,
    displayName: profile.fullName || firebaseUser.displayName || "there",
  });
}

module.exports = { registerUser, resolveRegistrationLocation, createUserProfile, getUserProfile, updateUserProfile, resendVerificationEmail };
