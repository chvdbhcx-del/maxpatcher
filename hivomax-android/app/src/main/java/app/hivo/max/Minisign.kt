package app.hivo.max

import org.bouncycastle.crypto.digests.Blake2bDigest
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.util.Base64

/**
 * Checks a minisign signature ("ED": Ed25519 over the file's BLAKE2b-512, as .github/scripts/minisign.mjs and
 * `minisign -S` write it; legacy "Ed" over the raw file too) and its signed trusted comment.
 */
object Minisign {
    class Invalid(msg: String) : Exception(msg)

    /** Returns the trusted comment when [sig] is a valid signature of [data] by [publicKey]. */
    fun verify(publicKey: String, data: ByteArray, sig: String): String {
        val pk = decode(publicKey.trim())
        if (pk.size != 42 || pk[0] != 'E'.code.toByte() || pk[1] != 'd'.code.toByte()) throw Invalid("bad public key")
        val lines = sig.lines().map { it.trimEnd('\r') }.filter { it.isNotBlank() }
        val at = lines.indexOfFirst { it.startsWith("untrusted comment:") }
        if (at < 0 || lines.size < at + 4) throw Invalid("подпись повреждена")
        val s = decode(lines[at + 1])
        val trustedLine = lines[at + 2]
        val global = decode(lines[at + 3])
        if (s.size != 74 || global.size != 64 || !trustedLine.startsWith("trusted comment: ")) throw Invalid("подпись повреждена")
        if (!s.copyOfRange(2, 10).contentEquals(pk.copyOfRange(2, 10))) throw Invalid("подписано другим ключом")
        val key = Ed25519PublicKeyParameters(pk, 10)
        val signature = s.copyOfRange(10, 74)
        val message = when {
            s[0] == 'E'.code.toByte() && s[1] == 'D'.code.toByte() -> blake2b512(data)
            s[0] == 'E'.code.toByte() && s[1] == 'd'.code.toByte() -> data
            else -> throw Invalid("неизвестный тип подписи")
        }
        if (!ed25519(key, message, signature)) throw Invalid("контрольные суммы не совпадают с подписью")
        val trusted = trustedLine.removePrefix("trusted comment: ")
        if (!ed25519(key, signature + trusted.toByteArray(Charsets.UTF_8), global)) throw Invalid("подпись комментария неверна")
        return trusted
    }

    private fun decode(s: String): ByteArray = try {
        Base64.getDecoder().decode(s.trim())
    } catch (_: IllegalArgumentException) {
        throw Invalid("подпись повреждена")
    }

    private fun blake2b512(data: ByteArray): ByteArray {
        val d = Blake2bDigest(512)
        d.update(data, 0, data.size)
        return ByteArray(64).also { d.doFinal(it, 0) }
    }

    private fun ed25519(key: Ed25519PublicKeyParameters, msg: ByteArray, sig: ByteArray): Boolean {
        val v = Ed25519Signer()
        v.init(false, key)
        v.update(msg, 0, msg.size)
        return v.verifySignature(sig)
    }
}
