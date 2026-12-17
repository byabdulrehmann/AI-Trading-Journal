import { asAdmin, expect, open, signUp, test } from "./helpers";

// 40 KB of WAV: enough to pass the size check. The e2e server has no voice service, so it's never spoken.
const recording = { name: "me.wav", mimeType: "audio/wav", buffer: Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVEfmt "), Buffer.alloc(40 * 1024)]) };

test("coach voice: an administrator saves a recording only with consent, approves it, and without a service nobody hears it", async ({ page, guard }) => {
  guard.allow(/status of 404/);
  await asAdmin(page);
  await open(page, "/admin/coach-voice");
  const box = page.getByTestId("coach-voice");
  await expect(box.getByText(/voice service isn't set up/)).toBeVisible();
  await expect(box.getByText("No recording yet")).toBeVisible();

  await box.getByLabel("Recording").setInputFiles(recording);
  const save = box.getByRole("button", { name: "Save the recording" });
  await expect(save).toBeDisabled();
  await box.getByRole("checkbox").check();
  await save.click();
  await expect(box.getByText(/Recording saved .* Only administrators hear it/)).toBeVisible();
  await box.getByRole("button", { name: "Use this voice for everyone" }).click();
  await expect(box.getByText(/In use for every account since/)).toBeVisible();

  // No service on this server: nobody hears it, and the chat reads with the browser's voice.
  expect(await (await page.request.get("/api/voice")).json()).toMatchObject({ service: false, available: false });
  expect((await page.request.post("/api/voice/speak", { data: { text: "Hello" } })).status()).toBe(404);
  // The recording can't be fetched back by anyone.
  expect((await page.request.get("/api/voice/reference")).status()).toBe(405);

  await box.getByRole("button", { name: "Stop using it for everyone" }).click();
  page.on("dialog", (d) => void d.accept());
  await box.getByRole("button", { name: "Delete the recording" }).click();
  await expect(box.getByText("No recording yet")).toBeVisible();
});

test("coach voice: members don't see the setup and can't change it", async ({ page }) => {
  await signUp(page, "Member");
  await open(page, "/settings");
  await expect(page.getByTestId("coach-voice")).toHaveCount(0);
  expect((await (await page.request.get("/api/voice")).json()).admin).toBeNull();
  expect((await page.request.post("/api/voice/approve", { data: { approved: true } })).status()).toBe(403);
  expect((await page.request.delete("/api/voice/reference")).status()).toBe(403);
});
