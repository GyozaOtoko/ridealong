pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "Ridealong"
include(":app")

// Command-line builds need to know where the Android SDK is. Android Studio writes
// local.properties itself; if nobody has yet, use the SDK's standard location.
val localProperties = file("local.properties")
if (!localProperties.exists() && System.getenv("ANDROID_HOME") == null && System.getenv("ANDROID_SDK_ROOT") == null) {
    val home = System.getProperty("user.home")
    listOfNotNull(
        System.getenv("LOCALAPPDATA")?.let { "$it/Android/Sdk" }, // Windows
        "$home/Library/Android/sdk",                              // macOS
        "$home/Android/Sdk",                                      // Linux
    ).map(::File).firstOrNull { it.isDirectory }?.let {
        localProperties.writeText("sdk.dir=${it.invariantSeparatorsPath}\n")
    }
}
