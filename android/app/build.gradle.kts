import java.util.Properties

plugins {
    id("com.android.application")
}

// The app asks for a Supabase address on first launch, so the release build has none.
// Only the "personal" build type has the ones in ridealong.properties (git-ignored) built in.
val ridealong = Properties().apply {
    rootProject.file("ridealong.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}
val supabaseUrl = ridealong.getProperty("supabaseUrl")?.trim().orEmpty()
val supabaseKey = ridealong.getProperty("supabaseKey")?.trim().orEmpty()

val keystore = Properties().apply {
    rootProject.file("keystore.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

android {
    namespace = "dev.ridealong"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.ridealong"
        minSdk = 31
        targetSdk = 35
        versionCode = 7
        versionName = "0.5.1"
        buildConfigField("String", "SUPABASE_URL", "\"\"")
        buildConfigField("String", "SUPABASE_KEY", "\"\"")
    }

    signingConfigs {
        if (keystore.isNotEmpty()) create("release") {
            storeFile = rootProject.file(keystore.getProperty("storeFile"))
            storePassword = keystore.getProperty("storePassword")
            keyAlias = keystore.getProperty("keyAlias")
            keyPassword = keystore.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (keystore.isNotEmpty()) signingConfig = signingConfigs.getByName("release")
        }
        // Already connected to your project. For you only: don't share this one.
        create("personal") {
            initWith(getByName("release"))
            buildConfigField("String", "SUPABASE_URL", "\"$supabaseUrl\"")
            buildConfigField("String", "SUPABASE_KEY", "\"$supabaseKey\"")
        }
    }

    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
