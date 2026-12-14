import { afterEach, describe, expect, it } from "vitest";
import { requestOtp, usageFor, userForToken, verifyOtp } from "./auth";
import { makeTestStudio, seedIconJob, type TestStudio } from "./testing";
import { submitJob } from "./services";
import { readVaultSecret, saveVaultSecret, vaultSecretConfigured } from "./vault";

let studio: TestStudio;
afterEach(() => studio?.cleanup());

async function login(email: string) {
  let code = "";
  await requestOtp(studio, email, "1.2.3.4", async (_e, c) => { code = c; });
  return verifyOtp(studio, email, code);
}

describe("auth and usage", () => {
  it("creates account with OTP, session works, wrong code rejected", async () => {
    studio = makeTestStudio();
    let code = "";
    await requestOtp(studio, "User@Example.com", "1.2.3.4", async (_e, c) => { code = c; });
    expect(code).toMatch(/^\d{6}$/);
    expect(() => verifyOtp(studio, "user@example.com", code === "000000" ? "111111" : "000000")).toThrow();
    const { user, token } = verifyOtp(studio, "user@example.com", code);
    expect(user).toMatchObject({ email: "user@example.com", premium: false });
    expect(userForToken(studio, token)?.email).toBe("user@example.com");
    expect(() => verifyOtp(studio, "user@example.com", code)).toThrow();
  });

  it("OTP limit allows 3 codes per 10 minutes, failed sends do not count", async () => {
    studio = makeTestStudio();
    const ok = async () => {};
    await expect(requestOtp(studio, "a@example.com", "1.2.3.4", async () => { throw new Error("send failed"); })).rejects.toThrow("send failed");
    await requestOtp(studio, "a@example.com", "1.2.3.4", ok);
    await requestOtp(studio, "a@example.com", "1.2.3.4", ok);
    await requestOtp(studio, "a@example.com", "1.2.3.4", ok);
    await expect(requestOtp(studio, "a@example.com", "1.2.3.4", ok)).rejects.toMatchObject({ details: { retryAfterSeconds: expect.any(Number) } });
    studio.clock.advance(10 * 60 * 1000 + 1000);
    await requestOtp(studio, "a@example.com", "1.2.3.4", ok);
  });

  it("premium email is unlimited, free user stops at daily limit", async () => {
    studio = makeTestStudio({ config: { authRequired: true, dailyGenerationLimit: 2, premiumEmails: ["oakawol@gmail.com"] } });
    const free = (await login("free@example.com")).user;
    const premium = (await login("oakawol@gmail.com")).user;
    expect(premium.premium).toBe(true);
    const { project, request } = seedIconJob(studio);
    submitJob(studio, project.id, { kind: "generation", request }, "g1", free);
    submitJob(studio, project.id, { kind: "generation", request }, "g1", free);
    expect(usageFor(studio, free).usedToday).toBe(1);
    submitJob(studio, project.id, { kind: "generation", request }, "g2", free);
    expect(() => submitJob(studio, project.id, { kind: "generation", request }, "g3", free)).toThrow(/Daily limit|Limite diário/);
    for (let i = 0; i < 5; i++) submitJob(studio, project.id, { kind: "generation", request }, `p${i}`, premium);
    expect(usageFor(studio, premium)).toMatchObject({ premium: true, dailyLimit: null, remainingToday: null });
  });

  it("vault encrypts NVIDIA key and seeded FLUX.3 profile exists", () => {
    studio = makeTestStudio();
    saveVaultSecret(studio.db, studio.clock, studio.config.paths.dataDir, "NVIDIA_API_KEY", "nvapi-test-secret-value");
    expect(vaultSecretConfigured(studio.db, "NVIDIA_API_KEY")).toBe(true);
    expect(readVaultSecret(studio.db, studio.config.paths.dataDir, "NVIDIA_API_KEY")).toBe("nvapi-test-secret-value");
    const raw = studio.db.get<{ payload: string }>("SELECT payload FROM vault_secrets WHERE name = 'NVIDIA_API_KEY'")!;
    expect(raw.payload).not.toContain("nvapi-test-secret-value");
    expect(studio.db.get("SELECT id FROM provider_profiles WHERE id = 'nvidia-flux3'")).toBeTruthy();
  });
});
