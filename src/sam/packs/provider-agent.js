import { defineSamOperation } from '../define.js';

/** Bind a host-selected provider adapter; ACP remains the run authority.
 * Provider credentials never come from operation inputs. */
export function createProviderAgentOperations(provider) {
  if (!provider || typeof provider.provider !== 'string') return [];
  const value = { type: 'object', additionalProperties: true };
  const id = { type: 'string', minLength: 1 };
  const resource = { type:'object', properties:{ id }, required:['id'], additionalProperties:false };
  const update = { type:'object', properties:{ id, body:value }, required:['id','body'], additionalProperties:false };
  const descriptors = [
    ['definition.create','createAgent',true,value,i=>[i]],
    ['definition.list','listAgents',false,value,i=>[i]],
    ['definition.get','getAgent',false,resource,i=>[i.id]],
    ['definition.update','updateAgent',true,update,i=>[i.id,i.body]],
    ['definition.delete','deleteAgent',true,resource,i=>[i.id]],
    ['session.create','createSession',true,value,i=>[i]],
    ['session.list','listSessions',false,value,i=>[i]],
    ['session.get','getSession',false,resource,i=>[i.id]],
    ['session.delete','deleteSession',true,resource,i=>[i.id]],
  ];
  return descriptors.filter(([, method])=>typeof provider[method]==='function').map(
    ([action,method,write,input_schema,args])=>defineSamOperation({
      id:'agent.'+action,module:'agent',action,version:1,
      summary:'Manage provider agent '+action,
      input_schema,auth:{account:true,provider:[provider.provider]},
      risk:write?'write':'read_only',
      execution:{lanes:['local'],model:'never',network:'required',
        sideEffects:write?'remote_write':'remote_read',
        provider_spend:action==='session.create'?'optional':'never'},
      async handler(input,context) {
        // Secret injection belongs to the trusted host, never serialized inputs.
        const body = input?.body || input;
        const settings = body?.default_environment || body?.environment;
        if (settings?.env && Object.keys(settings.env).length)
          throw Object.assign(new Error('Use the host credential resolver for environment secrets'),{code:'agent_inline_environment_secrets_forbidden'});
        return provider[method](...args(input), {signal:context.signal});
      },
    }));
}
