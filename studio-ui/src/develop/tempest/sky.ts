export const screen = `#version 300 es
out vec2 uv;
void main() {
    uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(uv * 2. - 1., 0., 1.);
}`;

export const air = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv;
out vec4 field;
uniform sampler3D weather;
uniform float t, aspect, cover;
uniform vec3 breeze;
float n(vec3 p) {
    return textureLod(weather, p / 64., 0.).r - .5;
}
const mat3 turn = mat3(.8,0.,.6, .36,.8,-.48, -.48,.6,.64);
float billow(vec3 p) {
    return .2 - abs(n(p));
}
float fold(vec3 p) {
    float f = n(p);
    p = 2.04 * turn * p;
    f += .54 * n(p);
    p = 2.07 * turn * p;
    f += .31 * billow(p);
    p = 2.03 * turn * p;
    f += .16 * billow(p);
    p = 2.13 * turn * p;
    return f + .085 * n(p) + .041 * n(2.2 * p);
}
vec2 view() {
    return vec2((uv.x - .5) * min(2.4, aspect), uv.y - .24);
}
float showers(vec2 q) {
    vec3 p = vec3((q.x + q.y * breeze.y) * 4. + breeze.x, q.y * .9, t * .0017 + 13.);
    return smoothstep(-.32,.43,fold(p) + .11 * n(p * vec3(38.,.5,1.)));
}
vec3 distanceLight(vec2 q) {
    float veil = showers(q);
    float gap = q.x + .42 + .21 * sin(t * .007);
    float pearl = exp(-3.1 * gap * gap);
    float haze = exp(-9. * abs(q.y - .064));
    float horizon = .02 + .17 * haze;
    float opening = exp(-6. * dot(vec2(gap,q.y-.23),vec2(gap,q.y-.23)));
    float light = .10 + .16 * pearl + .34 * opening;
    vec3 v = vec3(q * vec2(5.,8.) + vec2(.46*breeze.x,0.),.001*t);
    float cirrus = fold(v+vec3(n(v.yzx),n(v.zxy),0.));
    light *= .78 + .26 * smoothstep(-.26,.25,cirrus);
    light *= 1. - .7 * veil * (1. - smoothstep(-.05,.36,q.y));
    light = mix(light,horizon,.84 * (1. - smoothstep(-.075,.10,q.y)));
    return vec3(light, .12 + .19 * veil, haze * (.35 + .4 * (1. - veil)));
}
`;

export const bank = `${air}
float tower(float x) {
    return .94 + .46 * cos(x*2.2 + breeze.x*.74) + .42*sin(.9*x+breeze.x*.49);
}
float shape(vec3 p) {
    float roll = .24 * sin(p.z * 2.6 + .85 * p.x + breeze.x*.36 + .25);
    float base = .92 + roll - .21 * p.x;
    float slab = min(p.y-base,2.11-p.z);
    float distant = min(min(p.y-.49,tower(p.x)-p.y),p.z-3.72);
    float layer = max(slab, distant);
    vec3 v = p * vec3(2.24,3.1,1.17) + vec3(breeze.x,-t*.0014,1. + t*.0024);
    v += .98 * vec3(n(.82 * v.yzx), n(.88 * v.zxy), n(v * .9));
    v += .31 * vec3(n(3.1*v),n(3.2*v.zxy),n(3.3*v.yzx));
    return layer + .83 * fold(v) - .065 + cover;
}
void main() {
    vec2 q = view();
    vec3 sky = distanceLight(q);
    vec3 sum = vec3(0.);
    float trans = 1.;
    float z = .78;
    vec2 pixel = floor(gl_FragCoord.xy);
    vec3 random = fract(floor(pixel.xyx*.5) * vec3(.1031,.11369,.13787));
    random += dot(random,random.yzx+19.19);
    float seed = fract((random.x+random.y)*random.z + dot(mod(pixel,2.),vec2(.75,.5)));
    for (int i=0; i<80; ++i) {
        float dz = (fract(seed + float(i)*.618034)-.5) * .019;
        vec3 p = vec3(q,1.) * (z * (1.+dz));
        if (p.y < -.16 || trans < .005) break;
        float d = shape(p);
        if (d > -.065) {
            float density = smoothstep(-.065,.135,d);
            float stepAlpha = 1. - exp(-density * .36 * z);
            vec3 sun = vec3(-.16-.14*q.x,.035-.15*q.y,.115);
            float facing = shape(p + sun * .55);
            float shadow = shape(p + sun * 2.15);
            float shade = exp(-5.6*max(0.,facing+.04) - 3.2 * max(0.,shadow) - 2.5 * max(0.,d));
            float diffuse = .04 + .62 * shade + .16 * clamp(d-facing,0.,.6);
            float distanceFog = smoothstep(.7,6.3,z);
            float lit = diffuse * (.24 + 1.12 * sky.r) + .13 * distanceFog;
            float leak = exp(-1.18 * abs(z - 2.16)) * (.23 + .87 * shade);
            sum += trans * stepAlpha * vec3(lit,leak,.04 * distanceFog);
            trans *= 1. - stepAlpha;
        }
        z *= 1.026;
    }
    vec3 result = sum + trans * sky;
    float fall = showers(q + vec2(.44,.0));
    float mass = smoothstep(.48,1.4,tower((q.x + (q.y-.15)*breeze.y)*4.2));
    float curtain = mix(.35,.95,mass) * breeze.z;
    float wet = (1. - smoothstep(-.11,.17+.12*fall+.13*curtain,q.y)) * (.36+.47*fall+.17*curtain);
    result = mix(result,vec3(.052+.19*fall,.1+.1*fall,.12+.16*fall),wet);
    field = vec4(result, trans);
}`;

export const composition = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 colour;
uniform sampler2D a,b;
uniform vec4 flash;
uniform float blend,aspect;
float hash(float x) {
    vec3 v = fract(vec3(x) * vec3(.1031,.11369,.13787));
    v += dot(v,v.yzx+19.19);
    return fract((v.x+v.y)*v.z)-.5;
}
float split(float x, float seed) {
    float f=0.;
    float width=.076;
    for(int i=0; i<7; ++i){
        float k = x/width + seed;
        f += width * mix(hash(floor(k)),hash(floor(k)+1.),fract(k));
        width *= .48;
    }
    return f;
}
float channel(vec2 p, float key) {
    float bend = split(p.x,key);
    float d = abs(p.y - bend + p.x * .24);
    float arc = exp(-d*970.) + .22 * exp(-d*112.);
    float arm = .52 * exp(-abs(p.y+.82*p.x-.67*split(p.x,key+8.)-split(0.,key)+.67*split(0.,key+8.))*1200.);
    return (arc + arm * (1.-smoothstep(.01,.094,abs(p.x)))) * (1.-smoothstep(.03,.19,abs(p.x)));
}
vec4 filtered(sampler2D sky) {
    vec2 d = .35 / vec2(textureSize(sky,0));
    return .25 * (texture(sky,uv+d) + texture(sky,uv-d)
                + texture(sky,uv+vec2(-d.x,d.y)) + texture(sky,uv+vec2(d.x,-d.y)));
}
vec3 linearise(vec3 c) {
    return mix(pow((c+.055)/1.055,vec3(2.4)),c/12.92,lessThanEqual(c,vec3(.04045)));
}
vec3 display(vec3 c) {
    return mix(1.055*pow(c,vec3(1./2.4))-.055,12.92*c,lessThanEqual(c,vec3(.0031308)));
}
vec3 expose(vec3 moon, vec3 pulse) {
    const vec3 Y = vec3(.2126,.7152,.0722);
    vec3 base = linearise(moon);
    float gain = 1. - .2*smoothstep(.008,.092,dot(base,Y));
    vec3 lit = base*gain;
    if (flash.w > 0.) lit += linearise(moon+pulse)-base;
    float y = dot(lit,Y);
    float excess = max(0.,y-.165);
    float shoulder = y - excess*excess/(.325+excess);
    vec3 balanced = lit * (shoulder/max(y,1.e-7));
    float peak = max(balanced.r,max(balanced.g,balanced.b));
    float chroma = min(1.,(.535-shoulder)/max(peak-shoulder,.00001));
    return display(mix(vec3(shoulder),balanced,chroma));
}
void main() {
    vec4 f = mix(filtered(a),filtered(b),blend);
    vec2 q = (uv - flash.xy) * vec2(min(aspect,2.),1.18);
    float dist = dot(q,q) / (flash.z * flash.z);
    float light = flash.w * (.5 * exp(-dist * .65) + .84 * exp(-dist * 4.));
    float glow = smoothstep(-.04,1.,f.r);
    vec3 moon = vec3(.004,.009,.018) + mix(vec3(.3,.53,.77),vec3(1.04,1.09,1.),glow) * f.r;
    moon += vec3(.115,.061,.029)*f.b;
    vec3 pulse = (.095 + 1.56 * f.g) * vec3(.66,.69,1.) * light;
    if (flash.w > .36 && abs(q.x)<.19 && abs(q.y)<.2) {
        float arc = channel(q, floor(flash.x * 137.));
        pulse += vec3(.84,.87,1.) * arc * smoothstep(.36,.78,flash.w) * (.25 + .57 * f.a + .43 * f.g);
    }
    float horizon = (.12 + .88 * smoothstep(-.06,.29,uv.y)) * (1. - .92 * dot(uv-.5,uv-.5));
    vec3 rgb = expose(moon*horizon,pulse*horizon);
    float grain = fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))));
    colour = vec4(rgb + (grain-.5) / 185., 1.);
}`;
