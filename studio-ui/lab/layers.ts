import { air } from "../src/develop/tempest/sky.ts";

export const layers = `${air}
float sheet(vec2 p, float i) {
    vec3 v = vec3(p, 4. * i + t * .004);
    v.xy += vec2(t*.021, t*.002);
    v += .65 * vec3(n(v.yzx*.7), n(v.zxy*.71), n(v*.7));
    return fold(v);
}
void main() {
    vec2 q = view();
    vec3 sky = distanceLight(q);
    float trans = 1.;
    for (int i=0; i<3; ++i) {
        float j = float(i);
        vec2 p = vec2(q.x + .2 * q.y,q.y) * vec2(8.,16.) / (1.+j);
        float wave = .045 * sin(3. * q.x - t*.007);
        float base = .074 + j * .185 - .08 * j * q.x + wave;
        float body = (q.y - base) * 1.6 + cover;
        if (i == 0) body = .12 - abs(body - .12);
        float d = body + .78 * sheet(p,j);
        float edge = sheet(p + vec2(-.08,.16), j);
        float w = smoothstep(-.09,.17,d);
        float shade = exp(-max(0.,body+.78*edge) * 6.);
        float lit = (.11 - j * .036) + (.18 + .58 * sky.r)*shade;
        sky = mix(sky,vec3(lit,(.36+.44*shade) * (i==1 ? 1. : .28),0.),w);
        trans *= 1.-w;
    }
    field = vec4(sky,trans);
}`;
