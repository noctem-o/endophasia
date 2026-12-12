export const streaks = `#version 300 es
uniform float t, rain, wind, aspect;
uniform vec4 flash;
out vec2 local;
out float light;
float roll(uint k) {
    k ^= k >> 16u;
    k *= 0x7feb352du;
    k ^= k >> 15u;
    k *= 0x846ca68bu;
    k ^= k >> 16u;
    return float(k) / 4294967296.;
}
void main() {
    uint id = uint(gl_InstanceID) * 71u;
    float depth = pow(roll(id+1u), 3.);
    float speed = (.31 + depth * 1.45) * (.82 + .4 * roll(id+2u));
    float age = t * speed + roll(id+3u);
    uint fall = id + uint(floor(age)) * 7411u;
    float slope = wind + (roll(fall+4u)-.5)*.06;
    float y = 1.05 - 1.1 * fract(age);
    float x = 1.6 * roll(fall+5u) - .3 + (.5-y) * slope / aspect;
    vec2 p = vec2(x,y);
    vec2 q = (p - flash.xy) * vec2(aspect,1.);
    float gleam = flash.w * exp(-dot(q,q) * 7.);
    local = vec2((gl_VertexID & 1) * 2 - 1, (gl_VertexID & 2) - 1);
    float length = speed * (.008 + .009 * roll(fall+6u));
    float width = .00048 + .0007 * depth;
    vec2 delta = vec2((local.x * width - local.y * length * slope)/aspect,local.y * length);
    light = (.12 + .22 * depth + .39 * gleam) * (.16 + .84 * roll(fall+7u));
    light *= smoothstep(0.,.23,y) * smoothstep(-.09,.1,rain-roll(fall+8u));
    gl_Position = vec4((p + delta)*2.-1.,0.,1.);
}`;

export const drops = `#version 300 es
precision highp float;
in vec2 local;
in float light;
out vec4 colour;
void main() {
    float trace = max(0., 1. - abs(local.x)) * (1.-local.y*local.y);
    colour = vec4(.4,.56,.72,trace*trace*light);
}`;
