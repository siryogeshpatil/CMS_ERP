import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { MFA_FILE } from "../playwright.config";
import { E2E, signIn } from "./fixtures";

// Runs after the hall ticket photo story. The office prints Tanvi's identity card from her record, she downloads her own on her phone,
// and a library desk scans its code and sees that she is enrolled.
const tanvi = {
  email: "tanvi.joshi@student.test",
  password: "Tanvi-studies-2026!",
};
const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

test("an identity card the office prints and the student downloads, checked online", async ({
  page,
  browser,
}) => {
  await signIn(
    page,
    E2E.admin.email,
    E2E.admin.password,
    readFileSync(MFA_FILE, "utf8").trim(),
  );
  await nav(page).getByRole("link", { name: "Students", exact: true }).click();
  await page.getByLabel("Search by name or student number").fill("Tanvi");
  await page.getByRole("button", { name: "Search" }).click();
  await page
    .getByRole("row", { name: /Tanvi Joshi/ })
    .getByRole("link")
    .click();
  const office = page.waitForEvent("download");
  await page.getByRole("link", { name: "Identity card" }).first().click();
  const card = readFileSync(await (await office).path(), "latin1");
  expect(card).toContain("Student identity card");
  const code = card.match(/Check code ([0-9A-F]{12})/)![1];

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto("/login");
  await phone.getByLabel("Email").fill(tanvi.email);
  await phone.getByLabel("Password").fill(tanvi.password);
  await phone.getByRole("button", { name: "Sign in" }).click();
  await expect(phone).toHaveURL(/\/portal/);
  await phone.goto("/portal/certificates");
  const mine = phone.waitForEvent("download");
  await phone
    .getByRole("region", { name: "Identity card" })
    .getByRole("link", { name: "Download identity card" })
    .click();
  const own = readFileSync(await (await mine).path(), "latin1");
  expect(own).toContain(`Check code ${code}`);
  const number = own.match(
    /\(Enrolment no\.\) Tj ET\s*BT \/F1 [\d.]+ Tf [\d. ]+ Td \(([^)]+)\)/,
  )![1];

  const desk = await browser.newPage();
  await desk.goto(`/verify?number=${encodeURIComponent(number)}&code=${code}`);
  const result = desk.getByRole("region", { name: "Result" });
  await expect(result).toContainText(
    "This identity card is genuine. The student is enrolled.",
  );
  await expect(result).toContainText("Tanvi");
  await expect(result).toContainText(number);
});
