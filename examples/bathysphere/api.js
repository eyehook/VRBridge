const url = 'http://127.0.0.1:' + (process.env.PORT || 8181);

export async function api(operation, params={}) {
  const binary = operation === 'upload';
  const response = await fetch(url + (binary ? '/mesh/uploads' : '/execute'), {
    method:'POST', headers:{'Content-Type':binary ? 'application/octet-stream':'application/json'},
    body:binary ? params : JSON.stringify({operation,params})
  });
  const reply = await response.json();
  if (!reply.success) throw Error(operation+' '+JSON.stringify(reply.error));
  return reply.result;
}
