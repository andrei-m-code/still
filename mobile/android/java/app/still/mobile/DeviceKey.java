package app.still.mobile;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;

/** The key this phone signs in with. It is made in the Android Keystore and can't be read out or backed up. */
final class DeviceKey implements Connect.Signer {
  private static final String ALIAS = "still-connect", STORE = "AndroidKeyStore";

  private KeyStore load() throws Exception {
    KeyStore store = KeyStore.getInstance(STORE);
    store.load(null);
    if (!store.containsAlias(ALIAS)) {
      KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE);
      g.initialize(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
          .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
          .setDigests(KeyProperties.DIGEST_SHA256)
          .build());
      g.generateKeyPair();
    }
    return store;
  }

  @Override public String publicKey() throws Exception {
    return WebSocket.base64url(WebSocket.point((ECPublicKey) load().getCertificate(ALIAS).getPublicKey()));
  }

  @Override public byte[] sign(byte[] message) throws Exception {
    Signature s = Signature.getInstance("SHA256withECDSA");
    s.initSign((PrivateKey) load().getKey(ALIAS, null));
    s.update(message);
    return s.sign();
  }
}
