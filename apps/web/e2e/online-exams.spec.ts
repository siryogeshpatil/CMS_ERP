import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the assignment stories: Faculty One teaches COM101 to BCOM-2026, and Rohan Deshmukh
// (admitted to BCOM-2026) has portal access. The college's question-bank approval is on by default.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const BATCH = 'BCOM-2026 · BCom first year 2026';
const YEAR = '2027-28';
const SUBJECT = 'COM101 · Financial Accounting';
const EXAM = 'COM101 Online quiz 1';
const Q_MCQ = 'Which account is debited when the owner brings in cash as capital?';
const Q_TF = 'A trial balance that agrees proves the books are free of all errors.';
const Q_SHORT = 'Explain the difference between capital and revenue expenditure.';
const SEC_A = 'Section A: objective';
const SEC_B = 'Section B: written';
const PICTURE_ALT = 'A ledger with a machine bought and a repair paid';
// A 1 by 1 PNG, enough for the browser to draw.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** The picture is shown: drawn, not a broken image. */
async function expectPicture(where: Locator) {
  const img = where.getByRole('img', { name: PICTURE_ALT });
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
}

const local = (minutes: number) => {
  const d = new Date(Date.now() + minutes * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

async function pickOption(select: ReturnType<Page['getByLabel']>, text: string) {
  await expect(select.locator('option', { hasText: text })).toHaveCount(1);
  await select.selectOption((await select.locator('option', { hasText: text }).getAttribute('value'))!);
}

async function openBank(page: Page) {
  await nav(page).getByRole('link', { name: 'Question bank', exact: true }).click();
  await expect(page).toHaveURL(/\/question-bank/);
  await pickOption(page.getByLabel('Subject'), SUBJECT);
  await expect(page).toHaveURL(/subjectId=/);
}

async function writeQuestion(page: Page, q: { type: string; body: string; marks: string; options?: string[]; tf?: 'true' | 'false'; picture?: boolean }) {
  await page.getByRole('button', { name: 'New question' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Type').selectOption(q.type);
  await d.getByLabel('Marks *', { exact: true }).fill(q.marks);
  await d.getByLabel('Question *', { exact: true }).fill(q.body);
  for (const [i, text] of (q.options ?? []).entries()) await d.getByLabel(`Option ${'ABCDEF'[i]}`, { exact: true }).fill(text);
  if (q.tf) await d.getByLabel('Correct answer').selectOption(q.tf);
  await d.getByLabel('Difficulty').selectOption('easy');
  if (q.picture) {
    await d.getByLabel('Add a picture').setInputFiles({ name: 'ledger.png', mimeType: 'image/png', buffer: PNG });
    await d.getByLabel('What the picture shows').fill(PICTURE_ALT);
  }
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('region', { name: 'Question' })).toContainText(q.body);
}

async function chooseBatchYear(page: Page) {
  await expect(page).toHaveURL(/\/online-exams(\?|$)/);
  await expect(async () => {
    await page.getByLabel('Batch').selectOption({ label: BATCH }, { timeout: 2000 });
    await page.getByLabel('Academic year').selectOption({ label: YEAR }, { timeout: 2000 });
    await expect(page).toHaveURL(/\/online-exams\?batchId=.+&academicYearId=.+/, { timeout: 2000 });
  }).toPass();
}

async function openExam(page: Page) {
  await nav(page).getByRole('link', { name: 'Online exams', exact: true }).click();
  await chooseBatchYear(page);
  await page.getByRole('link', { name: EXAM }).click();
  await expect(page.getByRole('heading', { name: EXAM })).toBeVisible();
}

async function asRohan(page: Page) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal$/);
  await page.getByRole('navigation', { name: 'Portal sections' }).getByRole('link', { name: 'Exams' }).click();
}

test('the admin sets up an online exam type and a 2027-28 scheme with an online quiz', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Exam types', exact: true }).click();
  await page.getByRole('button', { name: 'New exam type' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Group').selectOption({ label: 'Demo Educational Group' });
  await d.getByRole('textbox', { name: 'Code *', exact: true }).fill('OQ');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill('Online quiz');
  await d.getByLabel('Counts towards (head)').fill('internal');
  await d.getByLabel('Mode').selectOption('online');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('cell', { name: 'Online quiz', exact: true })).toBeVisible();

  await nav(page).getByRole('link', { name: 'Academic calendar', exact: true }).click();
  await page.getByRole('button', { name: 'New academic year' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Label').fill(YEAR);
  await d.getByLabel('Start date').fill('2027-06-01');
  await d.getByLabel('End date').fill('2028-05-31');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(d).toBeHidden();

  await nav(page).getByRole('link', { name: 'Assessment schemes', exact: true }).click();
  await page.getByRole('button', { name: 'New scheme' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Programme').selectOption({ label: 'BCOM 2026' });
  await pickOption(d.getByLabel('Subject'), SUBJECT);
  await d.getByLabel('Academic year').selectOption({ label: YEAR });
  await d.getByLabel('Heads').fill(JSON.stringify({ internal: { formula: 'sum', outOf: 40 }, external: { formula: 'scaled', outOf: 60 } }));
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: SUBJECT })).toBeVisible();
  for (const [type, name, max] of [['OQ · Online quiz', 'Online quiz 1', '40'], ['ESE · End-semester exam', 'End-semester theory', '100']]) {
    await page.getByRole('button', { name: 'Add exam' }).click();
    const c = page.getByRole('dialog');
    await pickOption(c.getByLabel('Exam type'), type);
    await c.getByLabel('Name').fill(name);
    await c.getByLabel('Maximum marks').fill(max);
    await c.getByRole('button', { name: 'Save' }).click();
    await expect(c).toBeHidden();
  }
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('button', { name: 'Retire' })).toBeVisible();
});

test('the teacher writes a question, which waits for approval', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await openBank(page);
  await writeQuestion(page, { type: 'mcq', body: Q_MCQ, marks: '20', options: ['Cash', 'Capital', 'Drawings', 'Sales'] });
  await expect(page.getByRole('region', { name: 'Question' })).toContainText('Waiting for approval');
  // The teacher cannot approve their own question.
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
});

test('the admin approves it, then lets new questions be used straight away', async ({ page }) => {
  await asAdmin(page);
  await openBank(page);
  await page.getByLabel('Status').selectOption('draft');
  await page.getByRole('link', { name: Q_MCQ }).click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('region', { name: 'Question' })).toContainText('Approved');

  await nav(page).getByRole('link', { name: 'Exam settings', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const setting = page.getByLabel('New questions in the question bank');
  await expect(setting).toBeEnabled();
  await expect(setting).toHaveValue('true');
  await setting.selectOption('false');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
});

test('the teacher writes two more questions, builds the paper and publishes the exam', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await openBank(page);
  await writeQuestion(page, { type: 'tf', body: Q_TF, marks: '10', tf: 'false' });
  await expect(page.getByRole('region', { name: 'Question' })).toContainText('Approved');
  await openBank(page);
  // A rewording of a question already in the bank is pointed out while writing.
  await page.getByRole('button', { name: 'New question' }).click();
  const nd = page.getByRole('dialog');
  await nd.getByLabel('Question *', { exact: true }).fill('Which account is debited when the owner brings cash in as capital?');
  const similar = nd.getByRole('status').filter({ hasText: 'Similar questions already in the bank' });
  await expect(similar).toContainText(Q_MCQ);
  await expect(similar).toContainText('% alike');
  await nd.getByLabel('Question *', { exact: true }).fill(Q_SHORT);
  await expect(similar).toHaveCount(0);
  await nd.getByRole('button', { name: 'Cancel' }).click();
  await writeQuestion(page, { type: 'short', body: Q_SHORT, marks: '10', picture: true });
  await expect(page.getByRole('region', { name: 'Question' })).toContainText('Approved');
  await expectPicture(page.getByRole('region', { name: 'Question' }));

  await nav(page).getByRole('link', { name: 'Online exams', exact: true }).click();
  await chooseBatchYear(page);
  await page.getByRole('button', { name: 'Set an exam for COM101 Online quiz 1' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Instructions').fill('Answer all questions. Calculators are not needed.');
  await d.getByLabel('Opens at').fill(local(-5));
  await d.getByLabel('Closes at').fill(local(120));
  await d.getByLabel('Duration (minutes)').fill('20');
  await d.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: EXAM })).toBeVisible();

  // The paper in two sections: objective questions first, then the written one.
  await page.getByRole('button', { name: 'Sections', exact: true }).click();
  const sd = page.getByRole('dialog');
  await sd.getByRole('button', { name: 'Add a section' }).click();
  await sd.getByRole('button', { name: 'Add a section' }).click();
  await sd.getByLabel('Title of section 1 *').fill(SEC_A);
  await sd.getByLabel('Instructions for section 1').fill('Choose one answer for each question.');
  await sd.getByLabel('Title of section 2 *').fill(SEC_B);
  await sd.getByRole('button', { name: 'Save sections' }).click();
  await expect(sd).toBeHidden();
  const pick = page.getByRole('dialog');
  await page.getByRole('button', { name: `Add questions to ${SEC_A}` }).click();
  for (const body of [Q_MCQ, Q_TF]) await pick.getByRole('checkbox', { name: `Add: ${body}` }).check();
  await pick.getByRole('button', { name: 'Add 2 to the paper' }).click();
  await expect(pick).toBeHidden();
  await page.getByRole('button', { name: `Add questions to ${SEC_B}` }).click();
  await pick.getByRole('checkbox', { name: `Add: ${Q_SHORT}` }).check();
  await pick.getByRole('button', { name: 'Add 1 to the paper' }).click();
  await expect(pick).toBeHidden();
  const secA = page.getByRole('region', { name: SEC_A });
  await expect(secA).toContainText('Answer all 2 · 30 marks');
  await expect(secA).toContainText(Q_MCQ);
  await expect(page.getByRole('region', { name: SEC_B })).toContainText(Q_SHORT);
  await expect(page.getByRole('region', { name: 'Exam details' })).toContainText('3 questions · 40 of 40 marks');

  // Continuing on another phone will need the invigilator's code.
  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog');
  await settings.getByLabel('Continuing on another device needs a code from the invigilator').check();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings).toBeHidden();

  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish the exam' }).click();
  await expect(page.getByRole('region', { name: 'Exam details' })).toContainText('Published');
  await expect(page.getByRole('button', { name: 'Add questions' })).toHaveCount(0);
});

test('the student takes the exam on a phone, with answers saved as they go', async ({ page, browser }) => {
  await asRohan(page);
  const open = page.getByRole('region', { name: 'Open and upcoming' });
  await expect(open).toContainText('Open now');
  await open.getByRole('link', { name: new RegExp(EXAM) }).click();
  const about = page.getByRole('region', { name: 'About this exam' });
  await expect(about).toContainText('3 questions · 40 marks · 20 minutes');
  await expect(about.getByRole('list', { name: 'Sections' })).toContainText(`${SEC_A}: answer all 2`);
  await page.getByRole('button', { name: 'Start the exam' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start now' }).click();
  await expect(page.getByRole('timer', { name: 'Time left' })).toHaveText(/^(19|20):\d\d$/);

  // Questions come in a shuffled order: answer each by what it asks.
  for (let i = 1; i <= 3; i++) {
    await page.getByRole('navigation', { name: 'Questions' }).getByRole('button', { name: new RegExp(`^Question ${i}\\b`) }).click();
    const q = page.getByRole('region', { name: `Question ${i} of 3` });
    // Sections keep their order, so the written question comes last.
    await expect(q).toContainText(i < 3 ? SEC_A : SEC_B);
    const text = await q.innerText();
    if (text.includes(Q_MCQ)) await q.getByRole('radio', { name: 'Cash', exact: true }).check();
    else if (text.includes(Q_TF)) await q.getByRole('radio', { name: 'False' }).check();
    else {
      await expectPicture(q);
      await q.getByRole('textbox', { name: 'Your answer' }).fill('Capital expenditure buys lasting assets; revenue expenditure keeps the business running.');
    }
  }
  await expect(page.getByText(/All answers saved/)).toBeVisible();

  // Rohan's phone dies: on another phone the attempt needs a code from the invigilator.
  const attemptUrl = page.url();
  const origin = new URL(attemptUrl).origin;
  const second = await browser.newContext({ baseURL: origin });
  const phone = await second.newPage();
  await asRohan(phone);
  await phone.goto(attemptUrl);
  const ask = phone.getByRole('form', { name: 'Continue with a resume code' });
  await expect(ask).toContainText('Ask your invigilator for a code');
  await ask.getByLabel('Resume code').fill('000000');
  await ask.getByRole('button', { name: 'Continue the exam' }).click();
  await expect(ask).toContainText('That code is wrong or has expired');
  const staff = await browser.newContext({ baseURL: origin });
  const teacher = await staff.newPage();
  await signIn(teacher, faculty.email, faculty.password);
  await openExam(teacher);
  await teacher.getByRole('row', { name: /Rohan Deshmukh/ }).getByRole('link', { name: 'Attempt 1' }).click();
  const codeBox = teacher.getByRole('region', { name: 'Resume code' });
  await codeBox.getByRole('button', { name: 'Give a resume code' }).click();
  const code = async () => (await codeBox.getByRole('status').innerText()).match(/\b(\d{6})\b/)![1];
  await ask.getByLabel('Resume code').fill(await code());
  await ask.getByRole('button', { name: 'Continue the exam' }).click();
  await expect(phone.getByRole('navigation', { name: 'Questions' }).getByRole('button', { name: /answered/ })).toHaveCount(3);
  // The first phone comes back to life: it needs a new code now.
  await page.reload();
  const back = page.getByRole('form', { name: 'Continue with a resume code' });
  await expect(back).toBeVisible();
  const old = await code();
  await codeBox.getByRole('button', { name: 'Give a new code' }).click();
  await expect(codeBox.getByRole('status')).not.toContainText(old);
  await back.getByLabel('Resume code').fill(await code());
  await back.getByRole('button', { name: 'Continue the exam' }).click();
  await expect(page.getByRole('timer', { name: 'Time left' })).toBeVisible();
  await second.close();
  await staff.close();

  // Coming back to the attempt shows the saved answers.
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Questions' }).getByRole('button', { name: /answered/ })).toHaveCount(3);

  await page.getByRole('button', { name: 'Submit exam' }).click();
  const d = page.getByRole('dialog');
  await expect(d).toContainText('You have answered 3 of 3 questions.');
  await d.getByRole('button', { name: 'Submit', exact: true }).click();
  const receipt = page.getByRole('region', { name: 'Submission receipt' });
  await expect(receipt).toContainText('Attempt 1 submitted');
  await expect(receipt).toContainText('Your score will appear here when your teacher releases the results.');
});

test('the teacher closes the exam, marks the written answer, releases results and sends the marks on', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await openExam(page);
  await page.getByRole('button', { name: 'Close now' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close the exam' }).click();
  await expect(page.getByRole('region', { name: 'Exam details' })).toContainText('Closed');

  const row = page.getByRole('row', { name: /Rohan Deshmukh/ });
  await expect(row).toContainText('1 to mark');
  await row.getByRole('link', { name: 'Attempt 1' }).click();
  await expect(page.getByRole('region', { name: 'Score' })).toContainText('1 answer to mark');
  const short = page.getByRole('article').filter({ hasText: Q_SHORT });
  await expect(short).toContainText('lasting assets');
  await expectPicture(short);
  await short.getByLabel(/^Marks for question/).fill('7.5');
  await short.getByLabel(/^Feedback for question/).fill('Give an example of each.');
  await short.getByRole('button', { name: 'Save marks' }).click();
  await expect(page.getByRole('region', { name: 'Score' })).toContainText('37.5 of 40');

  await page.getByRole('link', { name: EXAM }).click();
  await expect(row).toContainText('37.5');
  await page.getByRole('button', { name: 'Release results' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Release results' }).click();
  await expect(page.getByRole('region', { name: 'Exam details' })).toContainText('Results released');

  await page.getByRole('button', { name: 'Send marks to the mark sheet' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Send marks to the mark sheet' }).click();
  await expect(page.getByText('Marks of 1 student are in the mark sheet.')).toBeVisible();
});

test('the student sees the score and the teacher’s feedback', async ({ page }) => {
  await asRohan(page);
  const done = page.getByRole('region', { name: 'Finished' });
  await expect(done).toContainText('37.5/40');
  await done.getByRole('link', { name: new RegExp(EXAM) }).click();
  await page.getByRole('region', { name: 'My attempts' }).getByRole('link', { name: /Attempt 1/ }).click();
  await expect(page.getByRole('region', { name: 'Submission receipt' })).toContainText('Score: 37.5');
  await expect(page.getByText('Teacher’s feedback: Give an example of each.')).toBeVisible();
});
