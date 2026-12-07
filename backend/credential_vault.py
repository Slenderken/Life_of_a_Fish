"""Server-side authenticated encryption for per-player Zhihu Access Secrets.

Uses only the Python standard library (SHA-256 CTR + HMAC-SHA256 with
player_id associated data) and a local 0600 key file next to the world DB.
Plaintext credentials never touch browser storage, logs, URLs, or snapshots.
"""
import base64
from hashlib import sha256
import hmac
import os
from pathlib import Path
import struct


KEY_BYTES = 32
NONCE_BYTES = 16
TAG_BYTES = 32
VERSION_PREFIX = 'v1:'


class CredentialVault:
    def __init__(self, key_path):
        self.key_path = Path(key_path).resolve()
        self._key = None

    def _load_or_create_key(self):
        if self._key is not None:
            return self._key
        self.key_path.parent.mkdir(parents=True, exist_ok=True)
        if self.key_path.is_file():
            raw = self.key_path.read_bytes()
            if len(raw) == KEY_BYTES:
                self._key = raw
                return self._key
        key = os.urandom(KEY_BYTES)
        flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, 'O_BINARY', 0)
        fd = os.open(str(self.key_path), flags, 0o600)
        try:
            os.write(fd, key)
        finally:
            os.close(fd)
        try:
            os.chmod(self.key_path, 0o600)
        except OSError:
            pass
        self._key = key
        return self._key

    @staticmethod
    def _keystream(enc_key, length):
        out = bytearray()
        counter = 0
        while len(out) < length:
            out.extend(sha256(enc_key + struct.pack('>I', counter)).digest())
            counter += 1
        return bytes(out[:length])

    def encrypt(self, player_id, plaintext):
        master = self._load_or_create_key()
        aad = str(player_id or '').encode('utf-8')
        data = str(plaintext or '').encode('utf-8')
        nonce = os.urandom(NONCE_BYTES)
        k_enc = hmac.new(master, b'enc:' + nonce, sha256).digest()
        k_mac = hmac.new(master, b'mac:' + nonce, sha256).digest()
        stream = self._keystream(k_enc, len(data))
        ciphertext = bytes(a ^ b for a, b in zip(data, stream))
        tag = hmac.new(k_mac, nonce + aad + b'\x00' + ciphertext, sha256).digest()
        blob = base64.b64encode(nonce + tag + ciphertext).decode('ascii')
        return VERSION_PREFIX + blob

    def decrypt(self, player_id, token):
        if not isinstance(token, str) or not token.startswith(VERSION_PREFIX):
            return None
        master = self._load_or_create_key()
        aad = str(player_id or '').encode('utf-8')
        try:
            raw = base64.b64decode(token[len(VERSION_PREFIX):].encode('ascii'), validate=True)
        except Exception:
            return None
        if len(raw) < NONCE_BYTES + TAG_BYTES:
            return None
        nonce = raw[:NONCE_BYTES]
        tag = raw[NONCE_BYTES:NONCE_BYTES + TAG_BYTES]
        ciphertext = raw[NONCE_BYTES + TAG_BYTES:]
        k_enc = hmac.new(master, b'enc:' + nonce, sha256).digest()
        k_mac = hmac.new(master, b'mac:' + nonce, sha256).digest()
        expected = hmac.new(k_mac, nonce + aad + b'\x00' + ciphertext, sha256).digest()
        if not hmac.compare_digest(tag, expected):
            return None
        stream = self._keystream(k_enc, len(ciphertext))
        plaintext = bytes(a ^ b for a, b in zip(ciphertext, stream))
        try:
            return plaintext.decode('utf-8')
        except UnicodeDecodeError:
            return None
