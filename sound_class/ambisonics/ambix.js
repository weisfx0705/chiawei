'use strict';
// ACN/SN3D. A camera pose maps local to world in WebGL, but the sound field
// must go world -> listener. Transpose and change axes (right,up,back -> Y,Z,X).
const SeatAmbix=(()=>{
 const root3=Math.sqrt(3);
 function rotation(m,channels=9){
  const r=[m[0],-m[1],m[2],-m[3],m[4],-m[5],m[6],-m[7],m[8]];
  if(channels===4)return r;
  // Each row below is a listener axis expressed in world XYZ coordinates.
  const x=[r[8],r[6],r[7]], y=[r[2],r[0],r[1]], z=[r[5],r[3],r[4]];
  // Express sqrt(3) (a.v)(b.v), minus its trace, in the five degree-2
  // harmonics used by src/mix.py. The trace cancels for orthonormal poses.
  function product(a,b){
   const xx=a[0]*b[0], yy=a[1]*b[1], zz=a[2]*b[2];
   return [a[0]*b[1]+a[1]*b[0], a[1]*b[2]+a[2]*b[1],
           (2*zz-xx-yy)/root3, a[0]*b[2]+a[2]*b[0], xx-yy];
  }
  const xx=product(x,x), yy=product(y,y);
  r.push(...product(x,y),...product(y,z),...product(z,z).map(v=>v*root3/2),
         ...product(x,z),...xx.map((v,i)=>(v-yy[i])/2));
  return r;
 }

 // Omnitone 2.0.0 HRIRs (Google, Apache 2.0, media/Omnitone-LICENSE.txt).
 // The order-specific filter sets are not interchangeable. Use discrete mono
 // branches to keep the ACN indices intact until the two ears are reconstructed.
 function decoder(ctx,channels,filters,output){
  const input=ctx.createChannelSplitter(channels);
  const ears=ctx.createChannelMerger(2);
  const gains=[];
  for(let out=0;out<channels;out++){
   const hr=filters[out>>1];
   if(hr.numberOfChannels!==2||hr.sampleRate!==48000||hr.length!==256)
    throw Error('Invalid binaural filter');
   const conv=ctx.createConvolver();
   conv.normalize=false;
   const kernel=ctx.createBuffer(1,hr.length,hr.sampleRate);
   kernel.copyToChannel(hr.getChannelData(out%2),0);
   conv.buffer=kernel;
   if(!out)input.connect(conv,0);
   else{
    const first=out<4?1:4, end=out<4?4:9;
    for(let src=first;src<end;src++){
     const g=ctx.createGain();
     g.gain.value=src===out?1:0;
     input.connect(g,src);g.connect(conv);gains.push(g.gain);
    }
   }
   conv.connect(ears,0,0);
   // Negative m changes sign across the median plane (ACN 1, 4, 5).
   if(out===1||out===4||out===5){
    const right=ctx.createGain();right.gain.value=-1;
    conv.connect(right);right.connect(ears,0,1);
   }else conv.connect(ears,0,1);
  }
  ears.connect(output);
  let last;
  function rotate(matrix){
   const coeff=rotation(matrix,channels),now=ctx.currentTime;
   for(let i=0;i<gains.length;i++){
    if(!last)gains[i].value=coeff[i];
    else if(last[i]!==coeff[i])gains[i].setTargetAtTime(coeff[i],now,.012);
   }
   last=coeff;
  }
  return {input,rotate};
 }
 return {rotation,decoder};
})();
