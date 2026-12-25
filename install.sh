#!/bin/sh
set -eu

REPO="${BAFBASE_REPO:-bafbase/bafbase}"
PREFIX="${BAFBASE_PREFIX:-${PREFIX:-$HOME/.local}}"
VERSION="${BAFBASE_VERSION:-latest}"
BASE_URL="${BAFBASE_BASE_URL:-https://github.com/${REPO}/releases}"

usage() {
    cat <<'EOF'
Install a prebuilt BafBase release binary.

Usage:
  install.sh [--prefix <dir>] [--version <version>]

Options:
  --prefix <dir>     Install prefix (default: $HOME/.local)
  --version <ver>    Release version/tag to install, e.g. 0.1.0 or v0.1.0 (default: latest)
  -h, --help         Show this help message

Environment variables:
  BAFBASE_PREFIX / PREFIX   Override install prefix
  BAFBASE_VERSION           Override release version
  BAFBASE_REPO              GitHub repository slug (default: bafbase/bafbase)
EOF
}

die() {
    printf 'Error: %s\n' "$*" >&2
    exit 1
}

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)
            [ $# -ge 2 ] || die "missing argument after --prefix"
            PREFIX="$2"
            shift 2
            ;;
        --prefix=*)
            PREFIX="${1#*=}"
            shift
            ;;
        --version)
            [ $# -ge 2 ] || die "missing argument after --version"
            VERSION="$2"
            shift 2
            ;;
        --version=*)
            VERSION="${1#*=}"
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            die "unknown option '$1' (run with --help for usage)"
            ;;
    esac
done

OS="$(uname -s)"
case "$OS" in
    Linux) OS_LOWER="linux" ;;
    *) die "unsupported operating system '$OS' (prebuilt releases currently target Linux)" ;;
esac

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
    x86_64|amd64) ARCH="x86_64" ;;
    aarch64|arm64) ARCH="aarch64" ;;
    *) die "unsupported CPU architecture '$ARCH_RAW' (supported: x86_64, aarch64)" ;;
esac

if command -v curl >/dev/null 2>&1; then
    FETCH_TOOL="curl"
elif command -v wget >/dev/null 2>&1; then
    FETCH_TOOL="wget"
else
    die "'curl' or 'wget' is required to download BafBase"
fi

command -v tar >/dev/null 2>&1 || die "'tar' is required to extract BafBase"

download_file() {
    url="$1"
    dest="$2"
    if [ "$FETCH_TOOL" = "curl" ]; then
        curl -fsSL "$url" -o "$dest"
    else
        wget -qO "$dest" "$url"
    fi
}

resolve_latest_tag() {
    latest_url="${BASE_URL}/latest"
    if [ "$FETCH_TOOL" = "curl" ]; then
        resolved="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$latest_url")"
    else
        resolved="$(wget --spider -S "$latest_url" 2>&1 | awk '/^[[:space:]]*[Ll]ocation:/ {loc=$2} END {print loc}' | tr -d '\r')"
    fi
    case "$resolved" in
        */tag/*) printf '%s\n' "${resolved##*/tag/}" ;;
        *) return 1 ;;
    esac
}

if [ "$VERSION" = "latest" ]; then
    TAG="$(resolve_latest_tag)" || die "could not determine latest release tag from ${BASE_URL}/latest"
else
    case "$VERSION" in
        v*) TAG="$VERSION" ;;
        *) TAG="v${VERSION}" ;;
    esac
fi

VER_NUM="${TAG#v}"
ARCHIVE_NAME="bafbase-${VER_NUM}-${OS_LOWER}-${ARCH}.tar.gz"
DOWNLOAD_URL="${BASE_URL}/download/${TAG}/${ARCHIVE_NAME}"
CHECKSUM_URL="${BASE_URL}/download/${TAG}/SHA256SUMS"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/bafbase-install.XXXXXX")"
cleanup() {
    rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

ARCHIVE_PATH="${TMP_DIR}/${ARCHIVE_NAME}"
CHECKSUM_PATH="${TMP_DIR}/SHA256SUMS"

printf 'Downloading %s...\n' "$DOWNLOAD_URL"
download_file "$DOWNLOAD_URL" "$ARCHIVE_PATH" || die "failed to download ${DOWNLOAD_URL}"

printf 'Verifying checksum...\n'
download_file "$CHECKSUM_URL" "$CHECKSUM_PATH" || die "failed to download ${CHECKSUM_URL}"

EXPECTED_LINE="$(awk -v name="$ARCHIVE_NAME" '$2 == name || $2 == ("*" name) {print $1; exit}' "$CHECKSUM_PATH")"
[ -n "$EXPECTED_LINE" ] || die "checksum for '${ARCHIVE_NAME}' not found in SHA256SUMS"

if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL_SUM="$(sha256sum "$ARCHIVE_PATH" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
    ACTUAL_SUM="$(shasum -a 256 "$ARCHIVE_PATH" | awk '{print $1}')"
else
    die "'sha256sum' or 'shasum' is required to verify the download"
fi

[ "$ACTUAL_SUM" = "$EXPECTED_LINE" ] || die "checksum mismatch for ${ARCHIVE_NAME} (expected ${EXPECTED_LINE}, got ${ACTUAL_SUM})"

EXTRACT_DIR="${TMP_DIR}/extract"
mkdir -p "$EXTRACT_DIR"
tar -xzf "$ARCHIVE_PATH" -C "$EXTRACT_DIR" --strip-components=1

[ -f "${EXTRACT_DIR}/bafbase" ] || die "archive is missing bafbase binary"

BIN_DIR="${PREFIX%/}/bin"
mkdir -p "$BIN_DIR"
chmod 755 "${EXTRACT_DIR}/bafbase"
mv -f "${EXTRACT_DIR}/bafbase" "${BIN_DIR}/bafbase"

printf 'Installed %s to %s/bafbase\n' "$("${BIN_DIR}/bafbase" version)" "$BIN_DIR"

case ":${PATH}:" in
    *":${BIN_DIR}:"*) ;;
    *)
        printf "Note: '%s' is not in your PATH. Add it with:\n" "$BIN_DIR"
        printf '  export PATH="%s:$PATH"\n' "$BIN_DIR"
        ;;
esac
