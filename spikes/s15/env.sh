# Spike S15: the environment every dwa command of the spike runs in. Source it from the
# repository's root, with S15 set to an empty scratch folder.
# XDG_CONFIG_HOME points away from the personal dwa config, so its [monitor] command and
# personal roles stay out of the scratch workspace.
: "${S15:?set S15 to a scratch folder}"
export DWA_PROJECT=$S15/proj
export XDG_CONFIG_HOME=$S15/xdg
DWA_REPO=$PWD
dwa() { (cd "$DWA_REPO" && bun run --silent dwa "$@"); }
