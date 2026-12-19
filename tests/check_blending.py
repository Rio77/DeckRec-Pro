"""Run with Python + moderngl on a desktop OpenGL host."""
import moderngl as gl
from pathlib import Path
import ast, struct
ctx=gl.create_standalone_context()
src=Path('engine/gl_vaapi.c').read_text()
out=ctx.simple_framebuffer((1,1),components=4,dtype='f4')
out.use()
ctx.enable(gl.BLEND)
ctx.blend_func=gl.ONE,gl.ONE_MINUS_SRC_ALPHA
for part in src.split('static const char *FRAG_')[1:3]:
    body=''.join(ast.literal_eval(line.strip().rstrip(';')) for line in part.split('\n\n')[0].splitlines()[1:] if line.strip().startswith('"'))
    body=body[body.index('uniform sampler'):].replace('samplerExternalOES','sampler2D').replace('texture2D','texture').replace('varying','in').replace('gl_FragColor','result')
    p=ctx.program(vertex_shader='#version 330\nout vec2 v_uv;void main(){v_uv=vec2(.5);gl_Position=vec4(gl_VertexID==1?3:-1,gl_VertexID==2?3:-1,0,1);}',fragment_shader='#version 330\nout vec4 result;\n'+body)
    vao=ctx.vertex_array(p,[])
    p['u_uv_min']=(.5,.5)
    p['u_uv_max']=(.5,.5)
    if 'u_tex_size' in p: p['u_tex_size']=(1,1)
    for rgb,a,opaque,coverage,alpha,want in [(1,0,0,0,1,.2),(.4,.5,0,0,1,.5),(.8,.5,0,1,1,.5),(.8,0,1,0,.5,.5),(1,1,0,0,0,.2),(.8,2/3,0,1,.5,.4)]:
        out.clear(.2,.2,.2,1)
        tex=ctx.texture((1,1),4,struct.pack('4f',rgb,rgb,rgb,a),dtype='f4')
        tex.use()
        p['u_opaque']=opaque
        p['u_coverage']=coverage
        p['u_alpha']=alpha
        vao.render(vertices=3)
        got=struct.unpack('3f',out.read(dtype='f4'))
        assert max(abs(c-want) for c in got)<.001,(got,want)
        tex.release()
    print(part.split()[0], '6 passed')

