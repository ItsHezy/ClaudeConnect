# Source this in Git Bash before building. Uses the SDK and JDK that live in the Melo project.
MELO="F:/Claude/Melo/tools"
HERE="F:/Claude/ClaudeConnect"
export JAVA_HOME="$MELO/jdk17"
export ANDROID_HOME="$MELO/android-sdk"
export ANDROID_USER_HOME="$HERE/.local/android-user"
export ANDROID_AVD_HOME="$HERE/.local/avd"
export GRADLE_USER_HOME="$HERE/.local/gradle-home"
# Reads Melo's downloaded libraries without writing to them.
export GRADLE_RO_DEP_CACHE="$MELO/gradle-home/caches"
export PATH="/f/Claude/Melo/tools/jdk17/bin:/f/Claude/Melo/tools/gradle/bin:/f/Claude/Melo/tools/android-sdk/platform-tools:/f/Claude/Melo/tools/android-sdk/emulator:$PATH"
