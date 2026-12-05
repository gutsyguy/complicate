import { readFileSync } from "node:fs";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, setDoc } from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

// "demo-" projects run fully offline in the emulator and need no Firebase login.
const PROJECT_ID = "demo-complicate";
const ALICE = "alice";
const BOB = "bob";

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") },
  });
});

afterAll(() => testEnv.cleanup());

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (admin) => {
    await setDoc(doc(admin.firestore(), `users/${ALICE}`), { name: "Alice" });
    await setDoc(doc(admin.firestore(), `users/${ALICE}/resumes/r1`), { label: "Backend" });
  });
});

const GOOGLE_SIGN_IN = { firebase: { sign_in_provider: "google.com" } };
const aliceDb = () => testEnv.authenticatedContext(ALICE, GOOGLE_SIGN_IN).firestore();
const bobDb = () => testEnv.authenticatedContext(BOB, GOOGLE_SIGN_IN).firestore();
const anonymousDb = () => testEnv.unauthenticatedContext().firestore();

describe("users/{uid} and everything beneath it", () => {
  it("lets the owner read and write their profile document and nested documents", async () => {
    await assertSucceeds(getDoc(doc(aliceDb(), `users/${ALICE}`)));
    await assertSucceeds(setDoc(doc(aliceDb(), `users/${ALICE}`), { name: "Alice B" }));
    await assertSucceeds(getDoc(doc(aliceDb(), `users/${ALICE}/resumes/r1`)));
    await assertSucceeds(
      setDoc(doc(aliceDb(), `users/${ALICE}/resumes/r1/versions/v1`), { fileId: "x.pdf" }),
    );
    await assertSucceeds(getDocs(collection(aliceDb(), `users/${ALICE}/resumes`)));
    await assertSucceeds(deleteDoc(doc(aliceDb(), `users/${ALICE}/resumes/r1`)));
  });

  it("denies another signed-in user", async () => {
    await assertFails(getDoc(doc(bobDb(), `users/${ALICE}`)));
    await assertFails(setDoc(doc(bobDb(), `users/${ALICE}`), { name: "Mallory" }));
    await assertFails(getDoc(doc(bobDb(), `users/${ALICE}/resumes/r1`)));
    await assertFails(setDoc(doc(bobDb(), `users/${ALICE}/resumes/r2`), { label: "x" }));
  });

  it("denies listing all users or querying across users", async () => {
    await assertFails(getDocs(collection(aliceDb(), "users")));
    await assertFails(getDocs(collectionGroup(bobDb(), "resumes")));
    await assertFails(deleteDoc(doc(bobDb(), `users/${ALICE}/resumes/r1`)));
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
      await assertFails(setDoc(doc(db, `users/${ALICE}/resumes/r2`), { label: "x" }));
    }
  });

  it("denies signed-out callers", async () => {
    await assertFails(getDoc(doc(anonymousDb(), `users/${ALICE}`)));
    await assertFails(setDoc(doc(anonymousDb(), `users/${ALICE}/resumes/r2`), { label: "x" }));
  });
});

describe("everything else", () => {
  it("is denied even to signed-in users", async () => {
    await assertFails(getDoc(doc(aliceDb(), "settings/global")));
    await assertFails(setDoc(doc(aliceDb(), "settings/global"), { x: 1 }));
  });
});
