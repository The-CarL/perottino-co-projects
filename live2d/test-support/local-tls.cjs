'use strict';

const { execFileSync } = require('node:child_process');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

async function makeLocalTls() {
  const directory = await mkdtemp(join(tmpdir(), 'lantern-local-tls-'));
  try {
    execFileSync('python3', ['-c', `
import datetime, ipaddress, sys
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
base = Path(sys.argv[1])
key = ec.generate_private_key(ec.SECP256R1())
subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
now = datetime.datetime.now(datetime.timezone.utc)
cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
    .public_key(key.public_key()).serial_number(x509.random_serial_number())
    .not_valid_before(now - datetime.timedelta(minutes=1))
    .not_valid_after(now + datetime.timedelta(hours=1))
    .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
    .sign(key, hashes.SHA256()))
(base / "local.key").write_bytes(key.private_bytes(serialization.Encoding.PEM,
    serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
(base / "local.crt").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
`, directory], { stdio: ['ignore', 'ignore', 'inherit'] });
    const [key, cert] = await Promise.all(['local.key', 'local.crt'].map((file) => readFile(join(directory, file))));
    return { key, cert };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

exports.makeLocalTls = makeLocalTls;
