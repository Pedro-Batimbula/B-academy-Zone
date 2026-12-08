def get_function(f):
    numbers ="1234567890"
    for i in range(len(f)):
        if f[i] in numbers:
            print("i:", f[i])
            for j in range(i+1, len(f)):
                if f[j] in numbers:
                    print("Ok:", f[i]+f[j])
                else:
                    if j-i!=1:
                        print(f[i])

  
    print(f)

get_function("2x-20")
