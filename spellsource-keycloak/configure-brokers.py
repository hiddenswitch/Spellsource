#!/usr/bin/env python3
"""Provision named brokers using an authenticated kcadm session and provider credentials from the environment."""
import argparse
import json
import os
import subprocess
from pathlib import Path

PROVIDERS = ('steam', 'discord', 'apple', 'google')


def representation(alias):
    config = {'syncMode': 'IMPORT'}
    provider_id = alias
    if alias == 'steam':
        provider_id = 'ggh-steam-openid2'
    if alias == 'discord':
        provider_id = 'oauth2'
        config.update(authorizationUrl='https://discord.com/oauth2/authorize',
                      tokenUrl='https://discord.com/api/oauth2/token',
                      userInfoUrl='https://discord.com/api/v10/users/@me',
                      userIDClaim='id', userNameClaim='username', emailClaim='email',
                      defaultScope='identify email', clientAuthMethod='client_secret_post')
    if alias != 'steam':
        config['clientId'] = required(alias.upper() + '_CLIENT_ID')
        if alias == 'apple':
            config.update(teamId=required('APPLE_TEAM_ID'), keyId=required('APPLE_KEY_ID'),
                          clientSecret=Path(required('APPLE_PRIVATE_KEY_FILE')).read_text())
        else:
            config['clientSecret'] = required(alias.upper() + '_CLIENT_SECRET')
    return dict(alias=alias, providerId=provider_id, displayName=alias.capitalize(), enabled=True,
                trustEmail=False, storeToken=False, firstBrokerLoginFlowAlias='first broker login', config=config)


def required(name):
    value = os.environ.get(name)
    if not value:
        raise SystemExit(f'{name} is required')
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('providers', nargs='+', choices=PROVIDERS)
    parser.add_argument('--realm', default='hiddenswitch')
    parser.add_argument('--native-client', action='store_true',
                        help='Also configure the public Unity device authorization client')
    parser.add_argument('--web-origin', action='append', default=[],
                        help='Exact WebGL origin allowed to request browser sign-in (repeatable)')
    parser.add_argument('--kcadm', default='kcadm.sh')
    parser.add_argument('--config', help='Path to the authenticated kcadm configuration')
    args = parser.parse_args()
    desired = [representation(alias) for alias in dict.fromkeys(args.providers)]
    options = ['-r', args.realm] + (['--config', args.config] if args.config else [])
    if args.native_client:
        client_id = 'spellsource-device'
        clients = json.loads(subprocess.check_output([
            args.kcadm, 'get', 'clients', '-q', 'clientId=' + client_id, *options]))
        client = dict(clientId=client_id, name='Spellsource', enabled=True, protocol='openid-connect',
                      publicClient=True, directAccessGrantsEnabled=False, standardFlowEnabled=False,
                      implicitFlowEnabled=False, serviceAccountsEnabled=False,
                      attributes={'oauth2.device.authorization.grant.enabled': 'true'})
        if args.web_origin:
            from urllib.parse import urlsplit
            for origin in args.web_origin:
                parsed = urlsplit(origin)
                if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment or '*' in origin:
                    raise SystemExit('--web-origin requires an exact HTTPS origin')
            client['webOrigins'] = args.web_origin
        if clients:
            client['attributes'] = {**clients[0].get('attributes', {}), **client['attributes']}
            operation = ['update', 'clients/' + clients[0]['id']]
        else:
            operation = ['create', 'clients']
        subprocess.run([args.kcadm, *operation, '-f', '-', *options],
                       input=json.dumps(client), text=True, check=True)
    endpoint = 'identity-provider/instances'
    result = subprocess.check_output([args.kcadm, 'get', endpoint, '--fields', 'alias,providerId', *options])
    existing = {item['alias']: item['providerId'] for item in json.loads(result)}
    for item in desired:
        alias = item['alias']
        if alias in existing and existing[alias] != item['providerId']:
            raise SystemExit(f'The existing {alias} alias uses a different provider type')
    for item in desired:
        alias = item['alias']
        operation = ['update', f'{endpoint}/{alias}'] if alias in existing else ['create', endpoint]
        subprocess.run([args.kcadm, *operation, '-f', '-', *options], input=json.dumps(item),
                       text=True, check=True)
        print(f'Configured {alias} in {args.realm}')


if __name__ == '__main__':
    main()
