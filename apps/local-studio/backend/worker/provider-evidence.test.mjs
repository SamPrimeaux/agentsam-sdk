import test from 'node:test';
import assert from 'node:assert/strict';
import {probeHostedProviderConnections} from './provider-evidence.js';
test('provider probe uses existing account OAuth resolvers and exports only evidence',async()=>{
 const account='acct_fixture';
 const view=await probeHostedProviderConnections({},account,{
  connectorStatus:async(_env,owner,provider)=>{
    assert.equal(owner,account);
    return [{connection_id:'install1',accountIdentifier:'fixture',status:'connected',scopes:['fixture.read']},
      {connection_id:'disabled',accountIdentifier:'disabled',status:'disabled',scopes:[]}];
  },
  listGitHubConnectionRepositories:async(req,_env,owner)=>{
    assert.equal(owner,account);assert.equal(new URL(req.url).searchParams.get('connection_id'),'github:fixture');
    return Response.json({ok:true,repositories:[{name:'private_fixture_repository'}],token:'SECRET_TOKEN'});
  },
  resolveConnectorAccess:async(_env,owner,provider,identifier,options)=>{
    assert.equal(owner,account);assert.equal(provider,'google_cloud');assert.equal(identifier,'fixture');
    assert.ok(options.requiredScopes.includes('https://www.googleapis.com/auth/cloud-platform.read-only'));
    return {ok:true,accessToken:'SECRET_TOKEN'};
  },
  fetchImpl:async(url,options)=>{
    assert.equal(url,'https://cloudresourcemanager.googleapis.com/v1/projects?pageSize=1');
    assert.equal(options.headers.authorization,'Bearer SECRET_TOKEN');
    return Response.json({projects:[]});
  }
 });
 assert.equal(view.providers.github.connections[0].resource_probe.state,'read_verified');
 assert.equal(view.providers.google_cloud.connections[0].resource_probe.state,'read_verified');
 assert.equal(view.providers.github.connections[1].resource_probe.state,'unverified');
 assert.doesNotMatch(JSON.stringify(view),/SECRET_TOKEN|private_fixture_repository/);
});
