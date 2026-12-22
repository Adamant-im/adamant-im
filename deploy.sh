#!/usr/bin/env bash
set -euo pipefail

DEPLOY_SUBDOMAIN_UNFORMATTED_LIST=()
if [ "${TRAVIS_PULL_REQUEST:-false}" != "false" ]
then
  DEPLOY_SUBDOMAIN_UNFORMATTED_LIST+=("${TRAVIS_PULL_REQUEST}-pr")
elif [ -n "${TRAVIS_TAG:-}" ] #TAG is not empty
then
  LATEST_TAG="$(git tag | grep -v rc | sort -t. -k 1,1n -k 2,2n -k 3,3n -k 4,4n | sed '1!G;h;$!d' | sed -n 1p)"
  echo "$LATEST_TAG"
  if [ "$TRAVIS_TAG" == "$LATEST_TAG" ]
  then
    DEPLOY_SUBDOMAIN_UNFORMATTED_LIST+=(latest)
  fi
  DEPLOY_SUBDOMAIN_UNFORMATTED_LIST+=("${TRAVIS_TAG}-tag")
else
  DEPLOY_SUBDOMAIN_UNFORMATTED_LIST+=("${TRAVIS_BRANCH:-dev}-branch")
fi


for DEPLOY_SUBDOMAIN_UNFORMATTED in "${DEPLOY_SUBDOMAIN_UNFORMATTED_LIST[@]}"
do
  echo "$DEPLOY_SUBDOMAIN_UNFORMATTED"
  SUBDOMAIN="$(printf '%s' "$DEPLOY_SUBDOMAIN_UNFORMATTED" | sed -E 's/[\/\.]+/-/g')"
  export SUBDOMAIN
done
cp ./dist/index.html ./dist/200.html

