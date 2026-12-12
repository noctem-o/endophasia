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
    vec3 p = vec3((q.x - q.y * .18) * 4. + .012 * t, q.y * .9, t * .003 + 13.);
    return smoothstep(-.32,.43,fold(p) + .11 * n(p * vec3(38.,.5,1.)));
}
vec3 distanceLight(vec2 q) {
    float veil = showers(q);
    float gap = q.x + .38 + .13 * sin(t * .007);
    float pearl = exp(-3.1 * gap * gap);
    float haze = exp(-9. * abs(q.y - .064));
    float horizon = .02 + .17 * haze;
    float opening = exp(-6. * dot(vec2(gap,q.y-.23),vec2(gap,q.y-.23)));
    float light = .08 + .25 * pearl + .44 * opening;
    vec3 v = vec3(q * vec2(5.,8.) + vec2(.005*t,0.),.002*t);
    float cirrus = fold(v+vec3(n(v.yzx),n(v.zxy),0.));
    light *= .78 + .26 * smoothstep(-.26,.25,cirrus);
    light *= 1. - .7 * veil * (1. - smoothstep(-.05,.36,q.y));
    light = mix(light,horizon,.84 * (1. - smoothstep(-.075,.10,q.y)));
    return vec3(light, .045 + .14 * veil, haze * (.35 + .4 * (1. - veil)));
}
`;

export const bank = `${air}
float shape(vec3 p) {
    float roll = .24 * sin(p.z * 2.6 + .85 * p.x - t*.006 + .25);
    float base = .92 + roll - .21 * p.x;
    float tower = .82 + .42 * cos(p.x*2.2 + t*.006) + .34*sin(.9*p.x+t*.009);
    float slab = min(p.y-base,2.11-p.z);
    float distant = min(min(p.y-.32,tower-p.y),p.z-3.72);
    float layer = max(slab, distant);
    vec3 v = p * vec3(2.24,3.1,1.17) + vec3(t*.011,-t*.003,1. + t*.006);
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
    for (int i=0; i<64; ++i) {
        vec3 p = vec3(q*z,z);
        if (p.y < -.16 || trans < .005) break;
        float d = shape(p);
        if (d > -.065) {
            float density = smoothstep(-.065,.135,d);
            float stepAlpha = 1. - exp(-density * .51 * z);
            vec3 sun = vec3(-.16-.14*q.x,.035-.15*q.y,.115);
            float facing = shape(p + sun * .55);
            float shadow = shape(p + sun * 2.15);
            float shade = exp(-5.6*max(0.,facing+.04) - 3.2 * max(0.,shadow) - 2.5 * max(0.,d));
            float diffuse = .04 + .62 * shade + .16 * clamp(d-facing,0.,.6);
            float distanceFog = smoothstep(.7,6.3,z);
            float lit = diffuse * (.23 + .96 * sky.r) + .12 * distanceFog;
            float leak = exp(-1.52 * abs(z - 2.16)) * (.21 + .84 * shade);
            sum += trans * stepAlpha * vec3(lit,leak,.04 * distanceFog);
            trans *= 1. - stepAlpha;
        }
        z *= 1.033;
    }
    field = vec4(sum + trans * sky, trans);
}`;

export const composition = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 colour;
uniform sampler2D a,b;
uniform vec4 flash;
uniform float blend,aspect;
void main() {
    vec4 f = mix(texture(a,uv),texture(b,uv),blend);
    vec2 q = (uv - flash.xy) * vec2(min(aspect,2.),1.18);
    float dist = dot(q,q) / (flash.z * flash.z);
    float light = flash.w * (.42 * exp(-dist * .65) + .8 * exp(-dist * 4.));
    float glow = smoothstep(-.04,1.,f.r);
    vec3 rgb = vec3(.006,.012,.022) + mix(vec3(.38,.64,.81),vec3(1.,.99,.95),glow) * f.r;
    rgb += vec3(.132,.068,.027)*f.b;
    rgb += (.08 + 1.54 * f.g) * vec3(.61,.70,1.) * light;
    rgb *= (.12 + .88 * smoothstep(-.06,.29,uv.y)) * (1. - .92 * dot(uv-.5,uv-.5));
    rgb = min(rgb, vec3(.49)) + .277 * (1. - exp(-max(rgb-.49,vec3(0.))*3.61));
    float grain = fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))));
    colour = vec4(rgb + (grain-.5) / 185., 1.);
}`;
