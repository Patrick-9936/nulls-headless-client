# v70 WildCat script decompiler (WORKS)

Breakthrough: the per-cpk 138KB script is decrypted in libwildcat's memory when
the worker runs. memdump.c extracts the decrypted QuickJS bytecode region; the
bytecode (BC_VERSION 2, custom opcode table = quickjs/quickjs-opcode.h, 248 ops)
starts at dump offset 0x10010 -> v70-bytecode.bin.

qjsdis.py is a standalone QuickJS BC_VERSION-2 parser+disassembler (ported from
quickjs-2021-03-27 bc_read; custom quirks: module has an extra has_tla u8 before
func_obj; function has_debug is flag bit 10; first_atom = 265):
  python3 qjsdis.py v70-bytecode.bin quickjs/quickjs-opcode.h 265
It parses all 540 functions and resolves atoms. Key functions found:
- func[465] "seeds": LoginMessage::encode hook + brawl70.877armv8_prepared_
  flattened_gp_key_lsb.so (the gp_key source, LSB steganography) + apkSize.
- func[505] "expected 6 seeds": config with clientData + login field 0x140 +
  (hookAddr, fieldOffset) pairs.
- func[121]: crypto_sign + writeByteArray (the signer).
=> login attestation = Ed25519 sign (key LSB-hidden in a prepared .so) written
into the login message. Next: disassemble these to get the exact signed message,
key extraction, and target field, then reimplement in the client.
