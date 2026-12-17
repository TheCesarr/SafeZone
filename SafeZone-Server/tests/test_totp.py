import base64

import totp

RFC_SECRET = base64.b32encode(b"12345678901234567890").decode()


def test_rfc6238_vectors():
    # RFC 6238 appendix B (SHA-1), last 6 digits
    for t, expected in [(59, "287082"), (1111111109, "081804"), (1111111111, "050471"),
                        (1234567890, "005924"), (2000000000, "279037"), (20000000000, "353130")]:
        assert totp.verify_totp(RFC_SECRET, expected, 0, now=t) == t // 30


def test_code_cannot_be_used_twice():
    step = totp.verify_totp(RFC_SECRET, "287082", 0, now=59)
    assert step is not None
    assert totp.verify_totp(RFC_SECRET, "287082", step, now=59) is None


def test_neighbouring_steps_accepted_but_not_far_ones():
    code = totp._code_at(RFC_SECRET, 1000)
    assert totp.verify_totp(RFC_SECRET, code, 0, now=1001 * 30) == 1000
    assert totp.verify_totp(RFC_SECRET, code, 0, now=1003 * 30) is None


def test_wrong_and_malformed_codes():
    for bad in ["000000", "12345", "1234567", "", None, "abcdef"]:
        assert totp.verify_totp(RFC_SECRET, bad, 0, now=59) is None


def test_backup_codes_single_use_and_forgiving_format():
    codes, stored = totp.new_backup_codes()
    assert len(codes) == 10 and len(set(codes)) == 10
    left = totp.use_backup_code(stored, codes[0].upper().replace("-", " "))
    assert left is not None and totp.backup_codes_left(left) == 9
    assert totp.use_backup_code(left, codes[0]) is None
    assert totp.use_backup_code(left, "zzzz-zzzz") is None


def test_new_secret_and_uri():
    s = totp.new_secret()
    assert len(s) == 32 and s.isalnum()
    uri = totp.otpauth_uri(s, "ali")
    assert uri.startswith("otpauth://totp/SafeZone%3Aali?secret=" + s)
