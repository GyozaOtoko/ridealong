import java.security.SecureRandom
import java.util.Properties

plugins {
    id("com.android.application") version "9.5.3" apply false
}

/**
 * ./gradlew setup
 *
 * Creates your own signing key.
 * Safe to run again: it never replaces a signing key that already exists.
 */
abstract class SetupTask : DefaultTask() {
    @get:Internal
    abstract val androidDir: DirectoryProperty

    /** Writes a file only its owner can read (where the file system supports that). */
    private fun writePrivate(file: File, text: String) {
        if (!file.exists()) file.createNewFile()
        file.setReadable(false, false)
        file.setReadable(true, true)
        file.writeText(text)
    }

    @TaskAction
    fun run() {
        val dir = androidDir.get().asFile
        val keyFile = File(dir, "ridealong.jks")
        val keyProps = File(dir, "keystore.properties")
        if (keyProps.exists()) {
            println("Kept your existing signing key.")
        } else if (keyFile.exists()) {
            throw GradleException("Found ridealong.jks without keystore.properties. Restore that file from your backup.")
        } else {
            createKey(keyFile, keyProps)
            println("Created your signing key. Back up ridealong.jks and keystore.properties somewhere private:")
            println("  without them you can't update the app, only uninstall and reinstall it.")
        }
        println("Next: gradlew assembleRelease")
    }

    private fun createKey(keyFile: File, keyProps: File) {
        val password = ByteArray(24).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
        val windows = System.getProperty("os.name").startsWith("Windows")
        val keytool = File(System.getProperty("java.home"), if (windows) "bin/keytool.exe" else "bin/keytool")
        // The password goes through the environment so it never shows in a process list.
        val process = ProcessBuilder(
            keytool.path, "-genkeypair", "-keystore", keyFile.path, "-alias", "ridealong",
            "-keyalg", "RSA", "-keysize", "4096", "-validity", "10000", "-dname", "CN=Ridealong",
            "-storepass:env", "RIDEALONG_KEY_PASSWORD", "-keypass:env", "RIDEALONG_KEY_PASSWORD",
        ).redirectErrorStream(true).apply { environment()["RIDEALONG_KEY_PASSWORD"] = password }.start()
        val output = process.inputStream.bufferedReader().readText()
        if (process.waitFor() != 0) throw GradleException("Could not create the signing key: $output")
        writePrivate(keyProps, "# Never commit this file.\nstoreFile=ridealong.jks\nstorePassword=$password\n" +
            "keyAlias=ridealong\nkeyPassword=$password\n")
    }
}

tasks.register<SetupTask>("setup") {
    group = "ridealong"
    description = "Creates your own signing key."
    androidDir.set(layout.projectDirectory)
    outputs.upToDateWhen { false }
}
