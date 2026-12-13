import * as T from 'three';

const { sin, cos, PI } = Math;
const tau = PI * 2;
const V = (x, y, z) => new T.Vector3(x, y, z);
const polar = (r, a, z) => V(r * cos(a), r * sin(a), z);
const iron = 0x35434a, shadow = 0x11191f, bronze = 0x915125, brass = 0xd69745;
const gold = 0xffd581, copper = 0xb85f39, steel = 0x809094;

export function cabin() {
  const root = new T.Group();
  const lamps = [-1, 1].flatMap(s => [V(s*.93,.43,-.78), V(s*.75,.37,.99)]);
  function add(geometry, color, p = V(), luminous = false) {
    const mesh = new T.Mesh(geometry, new T.MeshBasicMaterial({
      color, side:T.DoubleSide, vertexColors:true
    }));
    mesh.position.copy(p);
    mesh.userData.luminous = luminous;
    root.add(mesh);
    return mesh;
  }
  function rod(a,b,r,color,n=8,lit=false,open=false) {
    const delta = b.clone().sub(a);
    const mesh = add(new T.CylinderGeometry(r,r,delta.length(),n,1,open),color,
      a.clone().lerp(b,.5),lit);
    mesh.quaternion.setFromUnitVectors(V(0,1,0), delta.normalize());
    return mesh;
  }
  function axial(p,r,h,color,n) {
    rod(p.clone().add(V(0,0,-h/2)),p.clone().add(V(0,0,h/2)),r,color,n);
  }
  // Revolve a profile around the viewing axis. Independent strips keep machined edges crisp.
  function strip(r,z,R,Z,color,n=80,start=0,sweep=tau) {
    const geometry = new T.BufferGeometry(), xyz = [], indices = [];
    for (let i=0; i<=n; i++) {
      const a = start + sweep*i/n, j = i*2;
      xyz.push(r*cos(a), r*sin(a), z, R*cos(a), R*sin(a), Z);
      if (i<n) indices.push(j,j+1,j+2, j+1,j+3,j+2);
    }
    geometry.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return add(geometry,color);
  }
  function profile(points,n) {
    for (let i=1;i<points.length;i++) {
      const [r,z] = points[i-1], [R,Z,color] = points[i];
      strip(r,z,R,Z,color,n);
    }
  }
  // Steel shell, circumferential frames and longitudinal seams.
  const hull = (a,b,r=1.5) => polar(r*cos(b),a,r*sin(b));
  const first = -Math.asin(.7);
  const last = Math.acos(.62/1.5);
  for (let k=0;k<5;k++) {
    const b = first+(last-first)*k/5, step = (last-first)/5;
    for(let j=0;j<4;j++) {
      const t=b+j*step/4, u=t+step/4;
      strip(1.5*cos(t),1.5*sin(t),1.5*cos(u),1.5*sin(u),k%2?iron:0x304049,48);
    }
    if(k) {
      profile([[1.5,b-.037],[1.46,b-.024,shadow],[1.458,b+.024,0x576268],
        [1.5,b+.037,shadow]].map(([r,t,c])=>[r*cos(t),r*sin(t),c]),48);
      for(let j=0;j<24;j++){
        const a=(j+.5)*tau/24;
        if(hull(a,b).y> -1.21) rod(hull(a,b,1.46),hull(a,b,1.445),.013,steel,4);
      }
    }
    for(let j=0;j<16;j++) {
      const a=j*tau/16;
      for(let l=0;l<2;l++){
        const t=b+l*step/2;
        rod(hull(a,t,1.485),hull(a,t+step/2,1.485),.018,shadow,5,false,true);
      }
    }
  }
  // The aperture stays open all the way through the stepped retaining ring.
  profile([[.84,-1.18],[.84,-1.09,0x41636b],[.852,-1.072,gold],
    [.852,-1.035,bronze],[.869,-1.013,brass],[.881,-1.013,gold],
    [.889,-1.028,bronze],[.902,-1.028,shadow],[.91,-1.001,brass],
    [.923,-.99,gold],[1.025,-.99,0xb57636],[1.031,-.995,bronze],
    [1.036,-.991,gold],[1.052,-.991,brass],[1.075,-1.017,bronze],
    [1.09,-1.017,shadow],[1.119,-1.045,iron],[1.12,-1.08,shadow]],80);
  for(let j=0;j<24;j++) {
    const a = tau*(j+.5)/24;
    axial(polar(.974,a,-.99),.039,.009,shadow,8);
    axial(polar(.974,a,-.982),.034,.01,gold,8);
    axial(polar(.974,a,-.967),.029,.025,iron,6);
    axial(polar(.974,a,-.954),.021,.004,steel,6);
    strip(.926,-.988,.941,-.988,bronze,1,a,-.007);
  }
  // Rear access hatch with a raised coaming and locking wheel.
  profile([[.66,1.36],[.59,1.28,shadow],[.55,1.27,brass],[.52,1.27,bronze],
    [.49,1.31,shadow],[.46,1.3,steel],[.42,1.25,iron],[.003,1.25,0x435458]],48);
  axial(V(0,0,1.19),.085,.16,bronze,12);
  for(let i=0;i<16;i++) axial(polar(.566,tau*i/16,1.264),.019,.03,iron,6);
  function wheel(p,r,angle) {
    const point = (x,y,z) => V(x,y,z).applyAxisAngle(V(0,1,0),angle).add(p);
    add(new T.TorusGeometry(r,.016,6,32),0xb64125,p).rotation.y=angle;
    for(let i=0;i<6;i++) rod(p,point(r*cos(i*PI/3),r*sin(i*PI/3),0),.011,bronze,6);
    rod(point(0,0,-.036),point(0,0,.036),.046,brass,8);
  }
  wheel(V(0,0,1.105),.255,0);
  // Paired steam lines around the pressure hull, with regular compression fittings.
  for(const s of [-1,1]) {
    for(const [a,r,c] of [[-.28,.054,copper],[-.395,.028,brass],[.69,.035,copper]]) {
      const angle = s===1?a:PI-a;
      const pipe = t=>hull(angle,t,1.365);
      const points = Array.from({length:17},(_,i)=>pipe(-.84+i*.12));
      add(new T.TubeGeometry(new T.CatmullRomCurve3(points),20,r,8,false),c);
      for(const b of [-.74,-.36,0,.39,.8,1.02]) {
        rod(pipe(b-.034),pipe(b+.034),r+.011,bronze);
        rod(pipe(b-.013),pipe(b+.013),r+.016,brass);
      }
      for (const b of [-.84,1.08]) rod(pipe(b),hull(angle,b,1.54),r,c);
    }
    rod(V(s*1.33,-.38,0),V(s*1.08,-.38,0),.065,bronze,12);
    wheel(V(s*1.075,-.38,0),.143,PI/2);
  }
  // Caged amber lamps.
  for(const p of lamps) {
    const at = y=>p.clone().add(V(0,y,0));
    rod(p,p.clone().multiplyScalar(1.23),.042,bronze);
    rod(at(-.133),at(.133),.054,0xffdf80,12,true);
    for(const s of [-1,1]) {
      rod(at(s*.135),at(s*.166),.085,iron,12);
      rod(at(s*.126),at(s*.137),.078,brass,12);
      rod(at(s*.166),at(s*.192),.046,bronze,10);
    }
    for(let j=0;j<6;j++) {
      const offset=V(.069*cos(j*PI/3),0,.069*sin(j*PI/3));
      rod(at(-.13).add(offset),at(.13).add(offset),.0045,bronze,5,false,true);
    }
  }
  rod(V(0,-1.25,0),V(0,-1.21,0),.94,shadow,48);
  for(let j=-10;j<=10;j++) {
    const x=j*.084;
    add(new T.BoxGeometry(.077,.025,2*Math.sqrt(.92**2-x*x)),
      j%2?0x694534:0x583b2e,V(x,-1.203,0));
  }

  root.updateMatrixWorld(true);
  for(const mesh of root.children) shade(mesh,lamps);
  root.position.y=1.2;
  return root;
}

// Bake warm lamp attenuation, cool window light and polished highlights in linear RGB.
function shade(mesh,lamps) {
  const {position,normal} = mesh.geometry.attributes;
  const colors = new T.BufferAttribute(new Float32Array(3*position.count),3);
  const p=V(), n=V(), view=V(), light=V(), c=new T.Color();
  for(let i=0;i<position.count;i++) {
    p.fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
    n.fromBufferAttribute(normal,i).transformDirection(mesh.matrixWorld);
    view.copy(p).normalize().negate();
    if(n.dot(view)<0) n.negate();
    light.set(-p.x,.35-p.y,-1.4-p.z).normalize();
    const blue=Math.max(0,n.dot(light))*.48;
    const warm=.23+.13*n.y;
    c.setRGB(warm+blue*.43,warm+blue*.87,warm+blue*1.4);
    for(const lamp of lamps) {
      light.subVectors(lamp,p);
      const power=.146/(.06+light.lengthSq());
      const diffuse=.33+.67*Math.max(0,n.dot(light.normalize()));
      const spec=Math.max(0,n.dot(light.add(view).normalize()))**24;
      const value=power*(diffuse+2.4*spec);
      c.r+=value; c.g+=value*.57; c.b+=value*.22;
    }
    if(mesh.userData.luminous) c.setRGB(1,1,1);
    colors.setXYZ(i,c.r,c.g,c.b);
  }
  mesh.geometry.setAttribute('color',colors);
}
