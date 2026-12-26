"""Authenticated pairing for clients with a randomly generated 32-byte secret."""
import json
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.hashes import SHA256


class Channel:
    def __init__(self, secret, salt, server=True):
        assert len(secret) == 32 and len(salt) == 32

        def key(label):
            kdf = HKDF(algorithm=SHA256(), length=32, salt=salt, info=b'nas-subtitles/v1/' + label)
            return AESGCM(kdf.derive(secret))

        self.sender, self.reader = key(b'server'), key(b'client')
        if not server:
            self.sender, self.reader = self.reader, self.sender
        self.tx = self.rx = 0

    def seal(self, msg):
        if isinstance(msg, dict):
            msg = json.dumps(msg, ensure_ascii=False, separators=(',', ':')).encode()
        data = self.sender.encrypt(self.tx.to_bytes(12, 'big'), msg, None)
        self.tx += 1
        return data

    def open(self, data):
        result = self.reader.decrypt(self.rx.to_bytes(12, 'big'), data, None)
        self.rx += 1
        return result
