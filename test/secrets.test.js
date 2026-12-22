// What the audit log hides of what people typed (T1.18, QA of #600), and what it must not hide.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { maskSecrets, secretName } from '../js/lib/secrets.ts';

test('names of secrets are known, in English and German, however they are written', () => {
  const secret = `token token_hash apiTokenV2 client_secret clientSecret password password_old Passwort Passwörter
    PASSWÖRTER Passwoerter passwd passphrase pwd db_pw Kennwort Kennwörter credentials webhook_url authorization_header
    bearer cookie api_key apiKey APIKey api-key-id API-Schlüssel ApiSchlüssel Schlüssel Schluessel Zugangsschlüssel
    Lizenzschlüssel Geheimnis Geheimcode geheim Zugangsdaten Zugangscode Anmeldedaten auth auth_header oauth2 AuthType
    client_key clientKey private_key ssh_key access-keys session_key cipher_pass smtp_pass smtppass SMTPPass pass
    connection_string connectionString conn_str dsn DB_DSN session_id sessionID psk wifi_psk pin PIN hmi_pin userPin
    pin_code PIN-Code sas sas_url jwt otp`.split(/\s+/);
  const codes =
    `SPS-PIN,sps_pin,PIN SPS,PIN der SPS,PIN für die SPS,PLC PIN,PIN of the PLC,PIN PLC,PIN des Bedieners,PIN des Benutzers,PIN für den Benutzer,Benutzer-PIN,PIN_SPS,Sicherheitscode,Security code,
security_code,Unlock code,unlockCode,Entsperrcode,PUK,sim_puk,Access code,Passcode,pass_code,passCode,user pass code`.split(
      /,\s*/,
    );
  const missed = [...secret, 'API key', 'Kennwort HMI', 'privater Schlüssel', 'Passwo\u0308rter', ...codes].filter(
    (n) => !secretName(n),
  );
  assert.deepEqual(missed, []);
});

test('ordinary names are not', () => {
  const ordinary = `pinion pinion_teeth guide_pin ejector_pin_diameter pin_count spindle spinning key_figure keyway key
    keyboard monkey material_key Schlüsselweite Schlüsselnummer Drehmomentschlüssel Verteilerschlüssel pass_count
    pass_rate first_pass_yield weld_pass bypass passes compass passport author authority auto mass_kg sash session
    session_count connection strings compressor asset unit speed serial Kennlinie Kennzahl Zugang Geheimhaltung
    Barcode Fehlercode error_code postcode code_reader scrap_code Sicherheitsabstand security unlock Entsperrung puck
    spuk SPS sps_name guide_pin_of_mould description host url email`.split(/\s+/);
  const phrases = `guide pin operator side,ejector pin operator side,pin plc_1_position,locating pin for operator,
    dowel pin of the user station,Pin admin side,pin user count,pin sps side,guide pin of the plc,bypass code,
    compass code,weld pass code,first pass code,trespass codes,insecurity code,pass code count`.split(/,\s*/);
  assert.deepEqual([...ordinary, ...phrases].filter(secretName), []);
  // Nor any field Tiles itself records, but the two that are secrets.
  const messages = JSON.parse(readFileSync(new URL('../js/i18n/en.json', import.meta.url), 'utf8'));
  const own = Object.keys(messages)
    .filter((k) => k.startsWith('settings.audit.field.'))
    .map((k) => k.slice('settings.audit.field.'.length));
  assert.ok(own.length > 100);
  assert.deepEqual(own.filter(secretName), ['token', 'webhook']);
});

test('no tag, node, property or column of the sample plants and the evaluation plant is hidden', () => {
  const root = new URL('../data/sample-plants/', import.meta.url);
  const text = (path) => readFileSync(new URL(path, root), 'utf8');
  const files = readdirSync(root, { recursive: true }).filter((f) => !f.includes('generated'));
  const names = new Set();
  let plants = 0;
  for (const f of files) {
    if (f.endsWith('.csv')) for (const c of text(f).split(/\r?\n/, 1)[0].split(',')) names.add(c);
    if (f.endsWith('plant/tags.csv')) for (const line of text(f).trim().split('\n')) names.add(line.split(',')[0]);
    if (!f.endsWith('plant/ontology.json')) continue;
    plants += 1;
    for (const n of JSON.parse(text(f)).nodes) for (const name of [n.label, ...Object.keys(n.props)]) names.add(name);
  }
  assert.ok(plants >= 4 && names.size > 500, `${plants} plants, ${names.size} names`);
  const evaluation = readFileSync(new URL('../api/src/tiles_api/evaluation/plant.py', import.meta.url), 'utf8');
  for (const m of evaluation.matchAll(/"([^"\n]{1,60})"/g)) names.add(m[1]);
  assert.deepEqual([...names].filter(secretName), []);
});

test('in a value, a URL loses its password, its secret query values and a webhook its address', () => {
  const cases = {
    'https://ana:hunter@example.com/a?token=hunter&unit=K': 'https://ana:•••@example.com/a?token=•••&unit=K',
    'postgresql://app:hunter@db.example.com:5432/plant': 'postgresql://app:•••@db.example.com:5432/plant',
    'opc.tcp://ana:hunter@example.com:4840': 'opc.tcp://ana:•••@example.com:4840',
    'https://ana:hun@ter@example.com/': 'https://ana:•••@example.com/',
    'https://ana:hun#t/er@example.com/x': 'https://ana:•••@example.com/x',
    'https://:hunter@example.com/': 'https://:•••@example.com/',
    'https://ghp_hunter@example.com/r.git': 'https://•••@example.com/r.git',
    'see https://example.com/?a=1&api_key=hunter#top and https://b:hunter@example.com':
      'see https://example.com/?a=1&api_key=•••#top and https://b:•••@example.com',
    'https://example.com/?api%5Fkey=hunter&sig=hunter&key=hunter': 'https://example.com/?api%5Fkey=•••&sig=•••&key=•••',
    'https://example.com/cb#access_token=hunter&state=1': 'https://example.com/cb#access_token=•••&state=1',
    'Server=db;User=ana;Password=hun&ter;Port=1': 'Server=db;User=ana;Password=•••;Port=1',
    'Password="hunter hunter"; Port=1': 'Password=•••; Port=1',
    'Shared Access Key = hunter': 'Shared Access Key = •••',
    'https://acme.webhook.office.com/webhookb2/hunter@hunter/IncomingWebhook/hunter/x':
      'https://acme.webhook.office.com/•••',
    'https://prod-01.westeurope.logic.azure.com:443/workflows/hunter/triggers?sig=hunter':
      'https://prod-01.westeurope.logic.azure.com:443/•••',
    'https://a1.b2.environment.api.powerplatform.com/powerautomate/hunter':
      'https://a1.b2.environment.api.powerplatform.com/•••',
    'ACME.WEBHOOK.OFFICE.COM/webhookb2/hunter': 'ACME.WEBHOOK.OFFICE.COM/•••',
    'https://outlook.office.com/webhook/hunter': 'https://outlook.office.com/•••',
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(maskSecrets(text), want);
});

test('ordinary values stay as they are', () => {
  for (const text of [
    'https://example.com:8080/docs?page=2&unit=K&sort=key#pin',
    'https://example.com:8080/people/ana@example.com',
    'https://example.com/a?mail=ana@example.com',
    'ssh://git@example.com/r.git',
    'ana@example.com',
    'k=4; key=3; session=12; pinion=12',
    'Drehmomentschlüssel=5',
    'token',
    'Rotate the password on Monday',
    'https://office.com/webhook-guide',
    '',
  ])
    assert.equal(maskSecrets(text), text);
  const start = performance.now();
  for (const c of ['a', 'a.', 'a ', 'https://a:', 'a=', '"']) maskSecrets(c.repeat(50_000));
  assert.ok(performance.now() - start < 2000, 'a long value takes no longer than it should');
});
