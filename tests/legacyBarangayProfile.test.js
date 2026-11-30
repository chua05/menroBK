const test = require("node:test");
const assert = require("node:assert/strict");

const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

const store = { data: null };
const ref = {
  get: async () => ({ exists: !!store.data, data: () => ({ ...store.data }) }),
  update: async (updates) => { store.data = { ...store.data, ...updates }; },
};
stub("../src/config/firebase", {
  auth: {},
  db: { collection: () => ({ doc: () => ref }) },
});
stub("../src/utils/recordNumber.util", { nextRecordNumber: async () => "USR-1" });
stub("../src/services/email.service", { sendRegistrationEmails: async () => ({}), sendVerificationEmail: async () => ({}) });

const { getUserProfile, updateUserProfile } = require("../src/services/auth.service");

test.beforeEach(() => {
  store.data = {
    uid: "u1", fullName: "Old Name", username: "old", contactNumber: "09123456789",
    userType: "Volunteer", userTypeDetail: "", barangay: "North Poblacion", profileComplete: true,
  };
});

test("legacy non-dataset barangay stays complete on read", async () => {
  assert.equal((await getUserProfile("u1")).profileComplete, true);
});

test("legacy non-dataset barangay stays complete after a name-only update", async () => {
  const updated = await updateUserProfile("u1", { fullName: "New Name" });
  assert.equal(updated.profileComplete, true);
  assert.equal(updated.barangay, "North Poblacion");
});

test("an update that supplies an invalid barangay is rejected and not stored", async () => {
  await assert.rejects(updateUserProfile("u1", { barangay: "Atlantis" }), { message: "Please select a valid barangay in Bulan." });
  assert.equal(store.data.barangay, "North Poblacion");
});

test("an update that supplies a dataset barangay succeeds", async () => {
  const updated = await updateUserProfile("u1", { barangay: "Sigad" });
  assert.equal(updated.barangay, "Sigad");
  assert.equal(updated.profileComplete, true);
});

test("full ProfilePage payload with the unchanged legacy barangay saves a name change", async () => {
  const updated = await updateUserProfile("u1", {
    fullName: "New Name", username: "old", contactNumber: "09123456789", photoURL: "",
    userType: "Volunteer", userTypeDetail: "", barangay: "North Poblacion",
  });
  assert.equal(updated.fullName, "New Name");
  assert.equal(updated.barangay, "North Poblacion");
  assert.equal(updated.profileComplete, true);
});

test("unchanged legacy barangay is compared after trimming", async () => {
  const updated = await updateUserProfile("u1", { fullName: "Trim", barangay: "  North Poblacion " });
  assert.equal(updated.barangay, "North Poblacion");
});

test("switching between barangay-based sectors keeps the unchanged legacy barangay", async () => {
  const updated = await updateUserProfile("u1", { userType: "Barangay Official", barangay: "North Poblacion" });
  assert.equal(updated.userType, "Barangay Official");
  assert.equal(updated.barangay, "North Poblacion");
});

test("a sector change that newly requires a barangay validates the barangay", async () => {
  store.data = { ...store.data, userType: "Other", userTypeDetail: "Club", barangay: "North Poblacion" };
  await assert.rejects(
    updateUserProfile("u1", { userType: "Volunteer", userTypeDetail: "", barangay: "North Poblacion" }),
    { message: "Please select a valid barangay in Bulan." },
  );
  assert.equal(store.data.userType, "Other");
});
