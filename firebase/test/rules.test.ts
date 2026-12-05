import { readFileSync } from "node:fs";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  arrayUnion,
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

// "demo-" projects run fully offline in the emulator and need no Firebase login.
const PROJECT_ID = "demo-complicate";
const ALICE = "alice";
const BOB = "bob";
const VERSION_ID = "0b6f7c1e-4d2a-4f8e-9c3b-1a2b3c4d5e6f";
const SHA256 = "a".repeat(64);

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") },
  });
});

afterAll(() => testEnv.cleanup());

const fixedTime = Timestamp.fromDate(new Date("2025-01-01T00:00:00Z"));
const validExperience = () => ({
  title: "Engineer",
  company: "Acme",
  location: "Remote",
  employmentType: "full_time",
  startDate: "2023-04",
  endDate: null,
  current: true,
  description: "Built things.",
  createdAt: serverTimestamp(),
});
const validEducation = () => ({
  school: "State University",
  major: "Computer Science",
  degree: "bachelor",
  gpa: 3.8,
  startDate: "2019-09",
  endDate: "2023-05",
  createdAt: serverTimestamp(),
});
const validVariant = () => ({ name: "Backend", archived: false, createdAt: serverTimestamp() });
const validVersion = () => ({
  fileId: `${VERSION_ID}.pdf`,
  filename: "resume.pdf",
  sha256: SHA256,
  size: 1234,
  uploadedAt: serverTimestamp(),
  archived: false,
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (admin) => {
    const db = admin.firestore();
    await setDoc(doc(db, `users/${ALICE}`), { personal: { firstName: "Alice" }, skills: ["Go"] });
    await setDoc(doc(db, `users/${ALICE}/resumes/r1`), { name: "Backend", archived: false, createdAt: fixedTime });
    await setDoc(doc(db, `users/${ALICE}/resumes/r1/versions/${VERSION_ID}`), {
      ...validVersion(),
      uploadedAt: fixedTime,
    });
    await setDoc(doc(db, `users/${ALICE}/experiences/e1`), { ...validExperience(), createdAt: fixedTime });
  });
});

const GOOGLE_SIGN_IN = { firebase: { sign_in_provider: "google.com" } };
const aliceDb = () => testEnv.authenticatedContext(ALICE, GOOGLE_SIGN_IN).firestore();
const bobDb = () => testEnv.authenticatedContext(BOB, GOOGLE_SIGN_IN).firestore();
const anonymousDb = () => testEnv.unauthenticatedContext().firestore();

describe("ownership", () => {
  it("lets the owner read and write their profile and nested documents", async () => {
    await assertSucceeds(getDoc(doc(aliceDb(), `users/${ALICE}`)));
    await assertSucceeds(setDoc(doc(aliceDb(), `users/${ALICE}`), { personal: { firstName: "Alice B" } }, { merge: true }));
    await assertSucceeds(getDoc(doc(aliceDb(), `users/${ALICE}/resumes/r1`)));
    await assertSucceeds(getDocs(collection(aliceDb(), `users/${ALICE}/resumes/r1/versions`)));
    await assertSucceeds(getDocs(collection(aliceDb(), `users/${ALICE}/experiences`)));
    await assertSucceeds(deleteDoc(doc(aliceDb(), `users/${ALICE}/experiences/e1`)));
  });

  it("denies another signed-in user", async () => {
    await assertFails(getDoc(doc(bobDb(), `users/${ALICE}`)));
    await assertFails(setDoc(doc(bobDb(), `users/${ALICE}`), { skills: [] }));
    await assertFails(getDoc(doc(bobDb(), `users/${ALICE}/resumes/r1`)));
    await assertFails(setDoc(doc(bobDb(), `users/${ALICE}/resumes/r2`), validVariant()));
    await assertFails(deleteDoc(doc(bobDb(), `users/${ALICE}/experiences/e1`)));
  });

  it("denies listing all users or querying across users", async () => {
    await assertFails(getDocs(collection(aliceDb(), "users")));
    await assertFails(getDocs(collectionGroup(bobDb(), "resumes")));
  });

  it("denies the owner when signed in with a provider other than Google", async () => {
    const passwordDb = testEnv
      .authenticatedContext(ALICE, { firebase: { sign_in_provider: "password" } })
      .firestore();
    const anonymousSignInDb = testEnv
      .authenticatedContext(ALICE, { firebase: { sign_in_provider: "anonymous" } })
      .firestore();
    const noProviderDb = testEnv.authenticatedContext(ALICE, { firebase: {} }).firestore();
    for (const db of [passwordDb, anonymousSignInDb, noProviderDb]) {
      await assertFails(getDoc(doc(db, `users/${ALICE}`)));
      await assertFails(setDoc(doc(db, `users/${ALICE}/resumes/r2`), validVariant()));
    }
  });

  it("denies signed-out callers", async () => {
    await assertFails(getDoc(doc(anonymousDb(), `users/${ALICE}`)));
    await assertFails(setDoc(doc(anonymousDb(), `users/${ALICE}/resumes/r2`), validVariant()));
  });
});

describe("profile document", () => {
  it("accepts personal info, skills and a default resume, each on its own", async () => {
    const profile = doc(aliceDb(), `users/${ALICE}`);
    await assertSucceeds(
      setDoc(profile, { personal: { email: "a@example.com", linkedinUrl: "https://linkedin.com/in/a" } }, { merge: true }),
    );
    await assertSucceeds(setDoc(profile, { skills: arrayUnion("TypeScript") }, { merge: true }));
    await assertSucceeds(setDoc(profile, { defaultResumeId: "r1" }, { merge: true }));
    await assertSucceeds(setDoc(profile, { defaultResumeId: null }, { merge: true }));
  });

  it("lets a new user create the profile from any section", async () => {
    await assertSucceeds(setDoc(doc(bobDb(), `users/${BOB}`), { skills: arrayUnion("Rust") }, { merge: true }));
  });

  it("rejects unknown keys, non-https links and oversized lists", async () => {
    const profile = doc(aliceDb(), `users/${ALICE}`);
    await assertFails(setDoc(profile, { name: "Alice" }, { merge: true }));
    await assertFails(setDoc(profile, { personal: { nickname: "Al" } }, { merge: true }));
    await assertFails(setDoc(profile, { personal: { websiteUrl: "http://a.com" } }, { merge: true }));
    await assertFails(setDoc(profile, { personal: { websiteUrl: "javascript:alert(1)" } }, { merge: true }));
    await assertFails(setDoc(profile, { personal: { firstName: "x".repeat(61) } }, { merge: true }));
    await assertFails(setDoc(profile, { skills: Array.from({ length: 101 }, (_, i) => `s${i}`) }));
  });
});

describe("experiences and education", () => {
  it("accept valid entries and let the owner edit and delete them", async () => {
    await assertSucceeds(setDoc(doc(aliceDb(), `users/${ALICE}/experiences/e2`), validExperience()));
    await assertSucceeds(
      setDoc(doc(aliceDb(), `users/${ALICE}/experiences/e2`), { ...validExperience(), current: false, endDate: "2024-01" }),
    );
    await assertSucceeds(setDoc(doc(aliceDb(), `users/${ALICE}/education/ed1`), validEducation()));
    await assertSucceeds(setDoc(doc(aliceDb(), `users/${ALICE}/education/ed2`), { ...validEducation(), gpa: null }));
    await assertSucceeds(deleteDoc(doc(aliceDb(), `users/${ALICE}/education/ed1`)));
    // The app writes edits as partial updates; the stored createdAt is kept.
    await assertSucceeds(updateDoc(doc(aliceDb(), `users/${ALICE}/experiences/e1`), { title: "Staff Engineer" }));
    await assertFails(updateDoc(doc(aliceDb(), `users/${ALICE}/experiences/e1`), { id: "e1" }));
  });

  it("reject missing keys, unknown keys, bad enums, bad months and out-of-range GPA", async () => {
    const experience = doc(aliceDb(), `users/${ALICE}/experiences/bad`);
    const { endDate: _omitted, ...missingEndDate } = validExperience();
    await assertFails(setDoc(experience, missingEndDate));
    await assertFails(setDoc(experience, { ...validExperience(), salary: 1 }));
    await assertFails(setDoc(experience, { ...validExperience(), employmentType: "volunteer" }));
    await assertFails(setDoc(experience, { ...validExperience(), startDate: "2024-13" }));
    await assertFails(setDoc(experience, { ...validExperience(), startDate: "2024-00" }));
    await assertFails(setDoc(experience, { ...validExperience(), title: "" }));

    const education = doc(aliceDb(), `users/${ALICE}/education/bad`);
    await assertFails(setDoc(education, { ...validEducation(), gpa: 11 }));
    await assertFails(setDoc(education, { ...validEducation(), gpa: "3.8" }));
    await assertFails(setDoc(education, { ...validEducation(), degree: "mba" }));
    await assertFails(setDoc(education, { ...validEducation(), endDate: null }));
  });
});

describe("resume variants and versions", () => {
  const versionPath = `users/${ALICE}/resumes/r1/versions`;

  it("lets the owner create, rename and archive a variant, but never delete it", async () => {
    await assertSucceeds(setDoc(doc(aliceDb(), `users/${ALICE}/resumes/r2`), validVariant()));
    await assertSucceeds(updateDoc(doc(aliceDb(), `users/${ALICE}/resumes/r1`), { name: "Infra" }));
    await assertSucceeds(updateDoc(doc(aliceDb(), `users/${ALICE}/resumes/r1`), { archived: true }));
    await assertFails(
      updateDoc(doc(aliceDb(), `users/${ALICE}/resumes/r1`), { createdAt: Timestamp.fromDate(new Date("2030-01-01T00:00:00Z")) }),
    );
    await assertFails(deleteDoc(doc(aliceDb(), `users/${ALICE}/resumes/r1`)));
  });

  it("creates a version only with a matching file id, server time and archived=false", async () => {
    const id = "11111111-2222-4333-8444-555555555555";
    await assertFails(setDoc(doc(aliceDb(), `${versionPath}/${id}`), validVersion())); // fileId of another version
    await assertFails(
      setDoc(doc(aliceDb(), `${versionPath}/${id}`), { ...validVersion(), fileId: `${id}.docx` }),
    );
    await assertFails(
      setDoc(doc(aliceDb(), `${versionPath}/${id}`), { ...validVersion(), fileId: `${id}.pdf`, uploadedAt: fixedTime }),
    );
    await assertFails(
      setDoc(doc(aliceDb(), `${versionPath}/${id}`), { ...validVersion(), fileId: `${id}.pdf`, archived: true }),
    );
    await assertFails(setDoc(doc(aliceDb(), `${versionPath}/not-a-uuid`), { ...validVersion(), fileId: "not-a-uuid.pdf" }));
    await assertSucceeds(setDoc(doc(aliceDb(), `${versionPath}/${id}`), { ...validVersion(), fileId: `${id}.pdf` }));
  });

  it("keeps versions immutable except for archiving, and never deletable", async () => {
    const version = doc(aliceDb(), `${versionPath}/${VERSION_ID}`);
    await assertSucceeds(updateDoc(version, { archived: true }));
    await assertSucceeds(updateDoc(version, { archived: false }));
    await assertFails(updateDoc(version, { sha256: "b".repeat(64) }));
    await assertFails(updateDoc(version, { filename: "other.pdf" }));
    // A blind retry of the create is an update that resets uploadedAt, so it is refused: addVersion checks first.
    await assertFails(setDoc(version, validVersion()));
    await assertFails(deleteDoc(version));
  });
});

describe("self-identification", () => {
  it("accepts any subset of known answers, and an existing profile without them still updates", async () => {
    const profile = doc(aliceDb(), `users/${ALICE}`);
    await assertSucceeds(setDoc(profile, { personal: { firstName: "Al" } }, { merge: true }));
    await assertSucceeds(setDoc(profile, { selfId: { gender: "female", veteran: "decline" } }, { mergeFields: ["selfId"] }));
    await assertSucceeds(setDoc(profile, { selfId: {} }, { mergeFields: ["selfId"] }));
  });

  it("rejects unknown questions and values", async () => {
    const profile = doc(aliceDb(), `users/${ALICE}`);
    await assertFails(setDoc(profile, { selfId: { gender: "other" } }, { merge: true }));
    await assertFails(setDoc(profile, { selfId: { religion: "decline" } }, { merge: true }));
    await assertFails(setDoc(profile, { selfId: "decline" }, { merge: true }));
  });
});

describe("preferences", () => {
  it("accepts short pronouns and rejects unknown keys or long text", async () => {
    const profile = doc(aliceDb(), `users/${ALICE}`);
    await assertSucceeds(setDoc(profile, { preferences: { pronouns: "She/Her" } }, { merge: true }));
    await assertFails(setDoc(profile, { preferences: { pronouns: "x".repeat(31) } }, { merge: true }));
    await assertFails(setDoc(profile, { preferences: { salary: "lots" } }, { merge: true }));
  });
});

describe("eligibility", () => {
  const valid = { authorized: "yes", sponsorship: "no", relocate: "" };

  it("lets the owner save, read and delete one document per country", async () => {
    await assertSucceeds(setDoc(doc(aliceDb(), `users/${ALICE}/eligibility/US`), valid));
    await assertSucceeds(setDoc(doc(aliceDb(), `users/${ALICE}/eligibility/CA`), { ...valid, relocate: "yes" }));
    await assertSucceeds(getDocs(collection(aliceDb(), `users/${ALICE}/eligibility`)));
    await assertSucceeds(deleteDoc(doc(aliceDb(), `users/${ALICE}/eligibility/CA`)));
    await assertFails(getDoc(doc(bobDb(), `users/${ALICE}/eligibility/US`)));
    await assertFails(setDoc(doc(bobDb(), `users/${ALICE}/eligibility/US`), valid));
  });

  it("rejects bad country codes, bad answers, and missing or extra keys", async () => {
    const at = (code: string) => doc(aliceDb(), `users/${ALICE}/eligibility/${code}`);
    await assertFails(setDoc(at("us"), valid));
    await assertFails(setDoc(at("USA"), valid));
    await assertFails(setDoc(at("US"), { ...valid, authorized: "maybe" }));
    await assertFails(setDoc(at("US"), { ...valid, relocate: "no thanks" }));
    await assertFails(setDoc(at("US"), { authorized: "yes", sponsorship: "no" }));
    await assertFails(setDoc(at("US"), { ...valid, note: "x" }));
  });
});

describe("application history", () => {
  const APPLICATION_ID = "ashby_notion_1fc309c8-da20";
  const ATTEMPT_ID = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const applicationPath = `users/${ALICE}/applications/${APPLICATION_ID}`;
  const attemptPath = `${applicationPath}/attempts/${ATTEMPT_ID}`;
  const validApplication = () => ({
    ats: "ashby",
    companySlug: "notion",
    jobId: "1fc309c8-da20",
    company: "Notion",
    role: "Software Engineer",
    jobUrl: "https://jobs.ashbyhq.com/notion/1fc309c8-da20",
    description: "Build things.",
    latest: { attemptId: ATTEMPT_ID, status: "needs_confirmation", clickedAt: fixedTime },
  });
  const validAttempt = () => ({
    status: "needs_confirmation",
    confirmedBy: null,
    clickedAt: fixedTime,
    resume: {
      match: "verified",
      variantId: "r1",
      versionId: VERSION_ID,
      fileId: `${VERSION_ID}.pdf`,
      filename: "resume.pdf",
      sha256: SHA256,
    },
    answers: [{ label: "Name", state: "answered", value: "Alice" }],
  });
  const createBoth = (db: ReturnType<typeof aliceDb>, application: object, attempt: object) => {
    const batch = writeBatch(db);
    batch.set(doc(db, applicationPath), application);
    batch.set(doc(db, attemptPath), attempt);
    return batch.commit();
  };
  const seedAttempt = (attempt: object) =>
    testEnv.withSecurityRulesDisabled(async (admin) => {
      await setDoc(doc(admin.firestore(), applicationPath), validApplication());
      await setDoc(doc(admin.firestore(), attemptPath), attempt);
    });

  it("lets only the owner record and read an application", async () => {
    await assertSucceeds(createBoth(aliceDb(), validApplication(), validAttempt()));
    await assertSucceeds(getDocs(collection(aliceDb(), `${applicationPath}/attempts`)));
    await assertFails(getDoc(doc(bobDb(), applicationPath)));
    await assertFails(getDoc(doc(anonymousDb(), attemptPath)));
    await assertFails(createBoth(bobDb(), validApplication(), validAttempt()));
  });

  it("rejects applications with a mismatched id, bad keys, unsafe links or oversized text", async () => {
    const reject = (application: object) => assertFails(createBoth(aliceDb(), application, validAttempt()));
    await reject({ ...validApplication(), jobId: "other" });
    await reject({ ...validApplication(), ats: "workday" });
    await reject({ ...validApplication(), companySlug: "no_tion" });
    await reject({ ...validApplication(), jobUrl: "javascript:alert(1)" });
    await reject({ ...validApplication(), description: "x".repeat(20_001) });
    await reject({ ...validApplication(), salary: "x" });
    const { role: _role, ...missingRole } = validApplication();
    await reject(missingRole);
  });

  it("rejects attempts with inconsistent status, bad resumes or too many answers", async () => {
    const reject = (attempt: object) => assertFails(createBoth(aliceDb(), validApplication(), attempt));
    await reject({ ...validAttempt(), status: "submitted" });
    await reject({ ...validAttempt(), status: "submitted", confirmedBy: "user" });
    await reject({ ...validAttempt(), resume: { ...validAttempt().resume, sha256: "nothex" } });
    await reject({ ...validAttempt(), resume: { ...validAttempt().resume, fileId: "x.docx" } });
    await reject({ ...validAttempt(), resume: { match: "unknown", filename: "a.pdf", versionId: VERSION_ID } });
    await reject({ ...validAttempt(), answers: Array.from({ length: 101 }, () => ({})) });
    await assertSucceeds(createBoth(aliceDb(), validApplication(), { ...validAttempt(), resume: { match: "none" } }));
  });

  it("accepts an attempt already confirmed by the ATS", async () => {
    await assertSucceeds(
      createBoth(aliceDb(), validApplication(), { ...validAttempt(), status: "submitted", confirmedBy: "ats" }),
    );
  });

  it("lets an unresolved attempt change once, keeping its click time", async () => {
    await seedAttempt(validAttempt());
    const attempt = doc(aliceDb(), attemptPath);
    await assertSucceeds(updateDoc(attempt, { answers: [] }));
    await assertFails(updateDoc(attempt, { clickedAt: Timestamp.fromDate(new Date("2025-02-01T00:00:00Z")) }));
    await assertSucceeds(updateDoc(attempt, { status: "submitted", confirmedBy: "user" }));
    await assertFails(updateDoc(attempt, { status: "not_submitted", confirmedBy: "user" }));
  });

  it("never deletes history", async () => {
    await seedAttempt(validAttempt());
    await assertFails(deleteDoc(doc(aliceDb(), attemptPath)));
    await assertFails(deleteDoc(doc(aliceDb(), applicationPath)));
  });
});

describe("everything else", () => {
  it("is denied even to signed-in users", async () => {
    await assertFails(getDoc(doc(aliceDb(), "settings/global")));
    await assertFails(setDoc(doc(aliceDb(), "settings/global"), { x: 1 }));
    await assertFails(setDoc(doc(aliceDb(), `users/${ALICE}/notes/n1`), { text: "x" }));
    await assertFails(getDoc(doc(aliceDb(), `users/${ALICE}/notes/n1`)));
  });
});
