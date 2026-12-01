// Booking: a host lists a device; a renter finds, books and follows it through completion.
import { randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { API, WEB, register, suite, grantCredits, pairDesktop, sql } from './lib.mjs';

const { check, session, shot, finish } = suite();
const browser = await chromium.launch();
try {
  const host = await session(browser, 'host');
  const renter = await session(browser, 'renter');

  // Host: sign up, onboard, list a device ---------------------------------------------
  await register(host, 'Hana');
  await host.getByRole('button', { name: /Host a device/ }).click();
  await host.getByText('New device').waitFor();
  await host.getByLabel('Device name').fill('Lab 4090');
  await host.getByLabel('CPU model').fill('Ryzen 9 7950X');
  await host.getByLabel('System memory (GB)').fill('64');
  await host.locator('select[name=gpu_model]:not([disabled])').waitFor();
  await host.getByLabel('GPU model').selectOption('rtx-4090');
  check('choosing a GPU auto-fills its VRAM', (await host.getByLabel('GPU memory (GB, optional)').inputValue()) === '24');
  await host.getByLabel('Operating system').selectOption('Linux');
  await host.getByLabel('ZIP code').fill('14850');
  await host.getByLabel('This device runs on renewable energy').check();
  await host.getByLabel('Listing availability').selectOption('available');
  check('job acceptance defaults to automatic', (await host.getByLabel('Job acceptance').inputValue()) === 'automatic');
  await shot(host, '01-host-device-form.png');
  await host.getByRole('button', { name: 'Save listing' }).click();
  await host.getByRole('button', { name: /Continue to dashboard/ }).click();
  await host.getByText('Job dashboard.').waitFor();
  await host.getByText('No available desktop online', { exact: true }).waitFor({ timeout: 10000 });
  check('unpaired listing leaves the dashboard desktop status offline', true);
  check('device listed with specs', await host.getByText('Ryzen 9 7950X Â· 64 GB RAM Â· NVIDIA RTX 4090 Â· Linux').isVisible());

  await host.getByRole('button', { name: 'Edit', exact: true }).click();
  await host.locator('select[name=gpu_model]:not([disabled])').waitFor();
  check('editing restores the saved GPU after rates load', (await host.getByLabel('GPU model').inputValue()) === 'rtx-4090');
  await host.getByRole('button', { name: 'Save listing' }).click();
  await host.getByRole('heading', { name: 'Edit device', exact: true }).waitFor({ state: 'hidden' });

  const secret = Math.floor(Date.now() / 1000) + '.' + randomBytes(32).toString('hex');
  pairDesktop('Hana', secret);
  await host.getByText('Available desktop online', { exact: true }).waitFor();
  await host.getByText('Desktop · online', { exact: true }).waitFor();
  await register(renter, 'Rae', /Rent compute/);
  grantCredits('Rae');
  await renter.getByRole('link', { name: 'Find a host' }).click();

  async function book(name, link) {
    await renter.getByLabel('Job name').fill(name);
    if (link) {
      await renter.getByLabel('Or a public Python script or notebook link').fill(link);
    } else {
      await renter.getByLabel('Python file').setInputFiles({
        name: 'main.py', mimeType: 'text/plain', buffer: Buffer.from('print(1)'),
      });
    }
    await renter.getByRole('button', { name: 'Find hosts' }).click();
    await renter.getByRole('button', { name: 'Book', exact: true }).click();
    await renter.getByText('Request sent.').waitFor();
  }

  async function desktop(action, job, attempt) {
    const response = await fetch(API + '/api/hosts/work', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + secret, 'X-Grove-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, job, attempt }),
    });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }

  await book('Automatic workload');
  let queue = await desktop('queue');
  let offer = queue.offers[0];
  let attempt = randomUUID();
  check('automatic desktop sees the workload', queue.automatic && offer?.name === 'Automatic workload');
  const inputsBeforeStart = sql("select credits_reserved and reserve_micros > 0 from compute_jobs where name='Automatic workload'");
  check('booking reserves credits before execution', inputsBeforeStart === 't');
  await desktop('auto_accept', offer.id, attempt);
  const { files } = await desktop('inputs', offer.id, attempt);
  check('desktop receives the uploaded Python file', await (await fetch(files[0].url)).text() === 'print(1)');
  check('acceptance schedules without starting billing',
    sql("select status || ':' || (started_at is null)::text from compute_jobs where name='Automatic workload'") === 'scheduled:true');
  await desktop('begin', offer.id, attempt);
  check('only desktop execution starts the clock',
    sql("select status || ':' || (started_at is not null)::text from compute_jobs where name='Automatic workload'") === 'running:true');
  await desktop('cancel', offer.id, attempt);
  check('terminal desktop status releases the reserve',
    sql('select sum(reserved_micros) from wallets') === '0');

  sql("update host_devices set specs=jsonb_set(specs,'{acceptance}','\"manual\"')");
  await renter.goto(WEB + '/#account');
  await renter.getByRole('link', { name: 'Find a host' }).click();
  await renter.route('https://example.com/workload.ipynb', (route) => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    json: { nbformat: 4, metadata: { kernelspec: { language: 'python' } },
      cells: [{ cell_type: 'markdown', source: 'ignored' }, { cell_type: 'code', source: ['print(2)'] }] },
  }));
  await book('Manual workload', 'https://example.com/workload.ipynb');
  queue = await desktop('queue');
  offer = queue.offers[0];
  check('manual desktop sees the pending request', !queue.automatic && offer?.name === 'Manual workload');
  attempt = randomUUID();
  await desktop('accept', offer.id, attempt);
  const notebook = await desktop('inputs', offer.id, attempt);
  check('a notebook link delivers its Python cells as a script',
    await (await fetch(notebook.files[0].url)).text() === 'print(2)');
  await desktop('begin', offer.id, attempt);
  check('desktop approval starts a manually accepted job',
    sql("select status from compute_jobs where name='Manual workload'") === 'running');
  sql("update host_installations set last_seen=now()-interval '2 minutes'");
  await host.getByText('Desktop · offline', { exact: true }).waitFor();
  await host.getByText('No available desktop online', { exact: true }).waitFor();
  check('dashboard and device card both go offline when the desktop heartbeat expires', true);
} catch (error) {
  check('suite ran to the end', false, error.message.split('\n')[0]);
} finally {
  await browser.close();
}
finish();
